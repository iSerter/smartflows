import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, describe, expect, it } from 'vitest'
import { node, writeSplitTask } from '../../src/engine/implementation/testing/fixtures'
import { SLUG } from '../../src/engine/implementation/testing/landingFixture'
import { Harness, NO_CLARIFY, expectGone, expectVisible, focusWindow, ui } from './harness'

/** The start dialog, the clean-up and what the page says about a running build. */

let h: Harness
let page: Page
afterEach(() => h.stop())

const BUILDING = { ...NO_CLARIFY, implementation: { enabled: true, sandbox: { backend: 'local' } } }

async function startWithSplitTask(): Promise<void> {
  h = await Harness.start({ config: BUILDING })
  writeSplitTask(h.taskDir(h.alpha, SLUG), [node('T01', 0), node('T02', 1, ['T01'])])
  // The fixture's context is a stub that the server refuses to show.
  fs.rmSync(path.join(h.taskDir(h.alpha, SLUG), 'data', '00-context.json'))
  page = await h.signIn()
}

/** Serves the task with a build state that only a real build could produce. */
async function serveState(implementation: object, badge: string) {
  const detail = await h.api('GET', `/api/tasks/${SLUG}?projectId=${h.alpha.id}`)
  detail.state.badge = badge
  detail.state.canImplement = true
  detail.state.implementation = {
    started: true,
    running: false,
    readyToMerge: badge === 'READY_TO_MERGE',
    branch: 'smartflows/sample',
    backend: 'local',
    currentWave: null,
    waves: [{ wave: 0, status: 'passed', subtaskIds: ['T01'], checks: 'passed', passes: [] }],
    subtasks: [
      {
        subtaskId: 'T01',
        title: 'First',
        wave: 0,
        status: 'landed',
        audit: 'passed',
        checks: 'passed',
        passes: [],
        unacknowledgedProtectedPaths: [],
        unsandboxed: true
      }
    ],
    readySubtaskIds: [],
    landedSubtaskIds: ['T01'],
    pause: null,
    openEscalations: [],
    warnings: [],
    ...implementation
  }
  return h.net.fail(new RegExp(`^GET /api/tasks/${SLUG}\\?`), 200, detail)
}

const finding = {
  id: 'F1',
  sourceId: 'R1',
  scopeId: 'T01',
  severity: 'MINOR',
  title: 'A name could be clearer',
  evidence: '<img src=x onerror=alert(1)>',
  suggestedFix: 'Rename it',
  file: 'src/T01.ts',
  maybeFixed: true
}

it('shows the plan of a build before the consent, and asks again for another builder', async () => {
  await startWithSplitTask()
  // The server must not get this request, because it would start real CLIs.
  h.net.fail(/^POST .*\/actions\/implement/)
  await h.goTo(page, `${h.task(h.alpha, SLUG)}?doc=dag`)
  await ui.button(page, 'Start build…').click()
  const dialog = ui.dialog(page)
  await expectVisible(dialog.getByText('Longest chain'))
  await expectVisible(dialog.getByText('T01 → T02'))
  await expectVisible(dialog.getByText('Branch', { exact: true }))
  await expectVisible(dialog.getByText('Folder of the copies'))
  await expectVisible(dialog.getByText(/^T01: \S+ \(.+\) · default/))

  const text = (await dialog.textContent()) ?? ''
  expect(text.indexOf('Longest chain')).toBeLessThan(text.indexOf('without a sandbox. '))
  expect(text.indexOf('Agent runs')).toBeLessThan(text.indexOf('I have read the notice'))

  const builder = dialog.getByLabel('Builder', { exact: true })
  const configured = await builder.locator('option').first().textContent()
  expect(configured).toMatch(/^As configured \(.+\)$/)

  const confirm = dialog.getByRole('checkbox', { name: /may be built on this machine/ })
  await confirm.check()
  const other = await builder.locator('option:not([disabled])').nth(2).getAttribute('value')
  await builder.selectOption(other!)
  await expect.poll(() => confirm.isChecked()).toBe(false)
  await expectVisible(dialog.getByText(/· your choice/))
  expect(await builder.locator('option').first().textContent()).toBe(configured)
})

describe('a ready task with open findings', () => {
  const ready = {
    minorFindings: [finding],
    manualWork: [{ path: '.claude/settings.json', instructions: 'Add the hook' }]
  }

  it('lists them as text and opens the start dialog for a clean-up', async () => {
    await startWithSplitTask()
    await serveState(ready, 'READY_TO_MERGE')
    h.net.fail(/^POST .*\/preview$/, 200, {
      ok: true,
      preview: {
        action: 'implement',
        totalPlannedRuns: 5,
        minRuns: 2,
        maxRuns: 5,
        requiresConfirmation: false,
        confirmThreshold: 10,
        byAgent: {},
        byProvider: {},
        notes: [],
        cleanupFindingCount: 1,
        checkDuration: { checksMs: 90_000, recordPath: 'c.json' }
      }
    })
    const start = h.net.fail(/^POST .*\/actions\/implement/)
    await h.goTo(page, h.task(h.alpha, SLUG))

    await expectVisible(ui.main(page).getByText('A name could be clearer'))
    await expectVisible(ui.main(page).getByText('(may already be fixed)'))
    await expectVisible(ui.main(page).getByText(finding.evidence))
    await expectVisible(ui.main(page).getByText('Add the hook'))
    expect(await ui.main(page).locator('img[src="x"]').count()).toBe(0)

    await ui.button(page, 'Clean up findings…').click()
    const dialog = ui.dialog(page)
    await expectVisible(dialog.getByText('2 at least, 5 in the worst case'))
    await expectVisible(dialog.getByText('1m 30s'))
    const button = dialog.getByRole('button', { name: 'Start build' })
    expect(await button.isDisabled()).toBe(true)
    await dialog.getByRole('checkbox', { name: /use my subscriptions/ }).check()
    await button.click()
    await expect.poll(() => start.hits).toBe(1)
  })

  it('shows a stopped clean-up as a warning and lets the protected files be accepted', async () => {
    await startWithSplitTask()
    await serveState(
      {
        ...ready,
        waves: [
          {
            wave: 0,
            status: 'passed',
            subtaskIds: ['T01'],
            checks: 'passed',
            passes: [],
            unacknowledgedProtectedPaths: ['.husky/pre-commit']
          }
        ],
        cleanup: {
          wave: 0,
          reason: 'protected-path',
          message: 'The clean-up changed a protected file.',
          evidencePaths: ['run-ends/E1.json']
        }
      },
      'READY_TO_MERGE'
    )
    const accept = h.net.fail(/^POST .*\/actions\/ack-protected-paths/)
    await h.goTo(page, h.task(h.alpha, SLUG))

    const warning = page.getByRole('region', { name: 'Stopped clean-up' })
    await expectVisible(warning.getByText('The clean-up changed a protected file.'))
    await expectVisible(warning.getByText('data/04-implementation/run-ends/E1.json'))
    await expectVisible(ui.main(page).getByText('Every wave passed and the branch is ready'))

    await warning.getByRole('button', { name: 'Review protected files…' }).click()
    const dialog = ui.dialog(page)
    await expectVisible(dialog.getByText('Accept protected files of W0'))
    await expectVisible(dialog.getByText('.husky/pre-commit'))
    expect(await dialog.getByRole('button', { name: 'View the changes' }).count()).toBe(0)
    await dialog.getByRole('checkbox').check()
    await dialog.getByRole('button', { name: 'Accept these files' }).click()
    await expect.poll(() => accept.hits).toBe(1)
  })

  it('offers no clean-up without findings', async () => {
    await startWithSplitTask()
    await serveState({ minorFindings: [] }, 'READY_TO_MERGE')
    await h.goTo(page, h.task(h.alpha, SLUG))
    await expectVisible(page.getByRole('region', { name: 'Build progress' }))
    await expectGone(ui.button(page, 'Clean up findings…'))
  })
})

it('loads a silent build once more before it warns', async () => {
  await startWithSplitTask()
  const startedAt = new Date(Date.now() - 6 * 60_000).toISOString()
  const rule = await serveState(
    {
      running: true,
      activeBuilder: 'claude-opus',
      subtasks: [
        {
          subtaskId: 'T01',
          title: 'First',
          wave: 0,
          status: 'in-progress',
          audit: 'none',
          checks: 'none',
          passes: [],
          unacknowledgedProtectedPaths: [],
          unsandboxed: true,
          activity: { phase: 'building', agentId: 'claude-opus', agentRunId: 'r1', startedAt }
        }
      ],
      landedSubtaskIds: []
    },
    'IMPLEMENTING'
  )
  await h.goTo(page, h.task(h.alpha, SLUG))
  const progress = page.getByRole('region', { name: 'Build progress' })
  await expectVisible(progress.getByText(/may have slept/))
  await expectVisible(progress.getByText(/Your checkout does not change/))
  await expectVisible(progress.getByText(/Building · claude-opus · 6m/))
  // Elapsed times move on their own, and the warning asks for the task only once.
  const hits = rule.hits
  const before = await progress.getByRole('list', { name: 'Active work' }).textContent()
  await page.waitForTimeout(2_500)
  expect(await progress.getByRole('list', { name: 'Active work' }).textContent()).not.toBe(before)
  expect(rule.hits).toBe(hits)
  expect(hits).toBeGreaterThanOrEqual(2)
})

it('does not load the task again for output of an agent', async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, SLUG)
  page = await h.signIn()
  await h.goTo(page, h.task(h.alpha, SLUG))
  await ui.button(page, 'Start planning').click()
  const runs = await h.agents.waiting('propose', 2)
  await ui.button(page, 'Watch live').click()
  await page.waitForTimeout(2_000)

  const loads = (): number => h.net.requests.filter((r) => /^GET \/api\/tasks/.test(r)).length
  const before = loads()
  for (let i = 0; i < 5; i += 1) runs[0]!.say(`still thinking ${i}`)
  await expectVisible(page.getByText(/still thinking 4/))
  await page.waitForTimeout(1_500)
  expect(loads()).toBe(before)
  await focusWindow(page)
  await expect.poll(loads).toBeGreaterThan(before)
})
