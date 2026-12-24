import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Harness, expectVisible, ui } from './harness'

/** A started run is visible at once, and accidental clicks never start it twice. */

const SLUG = '01-first'

let h: Harness
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, SLUG)
})
afterEach(() => h.stop())

const running = (page: Page) => ui.row(page, SLUG).getByText('Agents working')
const watchLive = (page: Page) => ui.button(page, 'Watch live')

/** Lets a planning batch run to its end. */
async function finishBatch(): Promise<void> {
  h.agents.releaseAll()
  await expect
    .poll(async () => {
      const { state } = await h.api('GET', `/api/tasks/${SLUG}?projectId=${h.alpha.id}`)
      return `${state.badge} ${state.proposalReviewCount}`
    }, { timeout: 20_000 })
    .toMatch(/^WORKBENCH_READY [24]$/)
}

describe('a run that is started once', () => {
  let home: Page
  let task: Page
  beforeEach(async () => {
    home = await h.signIn()
    await expectVisible(ui.row(home, SLUG))
    task = await h.openTab({ hash: h.task(h.alpha, SLUG) })
    await expectVisible(ui.button(task, 'Start planning'))
  })

  it('is shown everywhere within a second and followed to the end', async () => {
    await ui.button(task, 'Start planning').click()
    await expectVisible(watchLive(task), 1_000)
    await expectVisible(running(home), 1_000)
    await expectVisible(ui.sidebar(home).getByText('Running (1)'), 1_000)

    const [first, second] = await h.agents.waiting('propose', 2)
    first!.release()
    second!.release()
    const reviews = await h.agents.waiting('review', 2)
    // Between proposals and cross-reviews the batch is still running.
    await expectVisible(watchLive(task), 1_000)
    await expectVisible(running(home), 1_000)
    for (const review of reviews) review.release()

    await expectVisible(ui.button(task, 'Synthesize master plan'))
    await expectVisible(ui.row(home, SLUG).getByText('Plans ready'))
  })

  it('shows a failing run without a reload', async () => {
    await h.action(h.alpha, SLUG, 'plan')
    await expectVisible(running(home), 1_000)
    await expectVisible(watchLive(task), 1_000)
    for (const run of await h.agents.waiting('propose', 2)) run.fail('The agent broke')
    await expectVisible(home.getByText(/The agent broke/))
    await expectVisible(ui.row(home, SLUG).getByText('Draft'), 2_000)
    await expectVisible(ui.button(task, 'Start planning'), 2_000)
  })

  it('shows a cancelled run without a reload', async () => {
    await h.action(h.alpha, SLUG, 'plan')
    await expectVisible(running(home), 1_000)
    await h.agents.waiting('propose', 2)
    const { runs } = await h.api('GET', '/api/runs')
    for (const run of runs) await h.api('POST', `/api/runs/${run.agentRunId}/cancel`)
    await expectVisible(ui.row(home, SLUG).getByText('Draft'), 2_000)
    await expectVisible(ui.button(task, 'Start planning'), 2_000)
  })
})

describe('an accidental second start', () => {
  let page: Page
  let stale: Page
  beforeEach(async () => {
    page = await h.signIn()
    await expectVisible(ui.row(page, SLUG).getByRole('button', { name: 'Start planning' }))
    stale = await h.openTab({ hash: h.task(h.alpha, SLUG), stale: true })
    await expectVisible(ui.button(stale, 'Start planning'))
  })

  it('does nothing on a double click', async () => {
    await ui.row(page, SLUG).getByRole('button', { name: 'Start planning' }).dblclick()
    await h.agents.waiting('propose', 2)
    await finishBatch()
    expect(h.net.countAnswers(/^200 POST .*\/actions\/plan$/)).toBe(1)
    expect(h.agents.count('propose')).toBe(2)
  })

  it('is refused in a second tab that does not know about the run', async () => {
    await ui.row(page, SLUG).getByRole('button', { name: 'Start planning' }).click()
    await h.agents.waiting('propose', 2)
    await ui.button(stale, 'Start planning').click()
    await expectVisible(stale.getByText('This task just changed'), 3_000)
    await expectVisible(watchLive(stale), 2_000)
    await finishBatch()
    expect(h.agents.count('propose')).toBe(2)
  })

  it('is refused in a stale tab after the batch has finished', async () => {
    await ui.row(page, SLUG).getByRole('button', { name: 'Start planning' }).click()
    await h.agents.waiting('propose', 2)
    await finishBatch()
    await ui.button(stale, 'Start planning').click()
    await expectVisible(stale.getByText('This task just changed'), 3_000)
    await expectVisible(ui.button(stale, 'Synthesize master plan'), 2_000)
    expect(h.agents.count('propose')).toBe(2)
  })
})

it('shows an error when an undo fails', async () => {
  const page = await h.signIn()
  await ui.row(page, SLUG).getByRole('button', { name: `Task actions for ${SLUG}` }).click()
  await page.getByRole('menuitem', { name: 'Cancel task' }).click()
  await expectVisible(ui.row(page, SLUG).getByText('Cancelled'))
  h.net.fail(/\/actions\/reopen$/)
  await page.getByRole('button', { name: 'Undo' }).click()
  await expectVisible(page.getByText(`Could not reopen ${SLUG}`))
})

describe('additional proposals', () => {
  let tabs: Page[]
  beforeEach(async () => {
    await h.signInQuietly()
    tabs = await Promise.all(
      [1, 2].map(() => h.openTab({ hash: h.task(h.alpha, SLUG), stale: true }))
    )
    for (const tab of tabs) {
      await ui.button(tab, '+ Proposal').click()
      // One agent, so that one start is one run.
      await ui.dialog(tab).getByRole('button', { name: /^agy-gemini/ }).click()
      await expectVisible(ui.dialog(tab).getByRole('button', { name: 'Launch proposals' }))
    }
  })
  const launch = (tab: Page) => ui.dialog(tab).getByRole('button', { name: 'Launch proposals' })

  it('start once when two tabs with the same state start them', async () => {
    await Promise.all(tabs.map((tab) => launch(tab).click()))
    await expect
      .poll(async () => {
        const refused = await Promise.all(
          tabs.map((tab) => tab.getByText('This task just changed').count())
        )
        return refused.filter((n) => n > 0).length
      }, { timeout: 5_000 })
      .toBe(1)
    await h.agents.waiting('propose', 1)
    expect(h.agents.count('propose')).toBe(1)
  })

  it('can be started again on purpose while the first ones run', async () => {
    const page = await h.openTab({ hash: h.task(h.alpha, SLUG) })
    for (const n of [1, 2]) {
      await ui.button(page, '+ Proposal').click()
      await launch(page).click()
      await h.agents.waiting('propose', n * 2)
      await expect.poll(() => ui.dialog(page).count()).toBe(0)
    }
  })
})
