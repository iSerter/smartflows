import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { node, writeSplitTask } from '../../src/engine/implementation/testing/fixtures'
import { SLUG } from '../../src/engine/implementation/testing/landingFixture'
import {
  Harness,
  NO_CLARIFY,
  expectGone,
  expectVisible,
  focusWindow,
  ui
} from './harness'

/** Named workflows: the New Task form, Settings, changing a task's workflow and recovery. */

let h: Harness
let page: Page
afterEach(() => h.stop())

const WORKFLOWS = {
  ...NO_CLARIFY,
  workflows: {
    thorough: {
      extends: 'plan-deep',
      description: 'For the risky changes',
      planning: { clarify: { enabled: false, agent: 'claude-opus' } }
    },
    ghostly: {
      extends: 'plan-standard',
      planning: { proposals: { agents: ['nobody'], blind: true } }
    }
  }
}

const configFile = (): string => path.join(h.alpha.dir, 'smartflows.json')
const readConfig = (): any => JSON.parse(fs.readFileSync(configFile(), 'utf-8'))
const readManifest = (slug: string): any =>
  JSON.parse(fs.readFileSync(path.join(h.taskDir(h.alpha, slug), 'data', 'manifest.json'), 'utf-8'))
const badge = async (slug: string): Promise<string> =>
  (await h.api('GET', `/api/tasks/${slug}?projectId=${h.alpha.id}`)).state.badge

describe('the New Task form', () => {
  beforeEach(async () => {
    h = await Harness.start({ config: WORKFLOWS })
    page = await h.signIn()
    await ui.main(page).getByRole('button', { name: 'New task' }).click()
  })

  it('lists every entry, preselects the default and disables a broken one', async () => {
    const select = ui.dialog(page).getByLabel('Workflow', { exact: true })
    await expect
      .poll(() => select.locator('option').allTextContents())
      .toEqual([
        'Project default (plan-standard)',
        'thorough',
        expect.stringMatching(/^ghostly — unavailable: .*nobody/),
        'plan-standard',
        'plan-deep',
        'full-factory',
        'quick-build'
      ])
    expect(await select.inputValue()).toBe('')
    expect(await select.locator('option[value="ghostly"]').isDisabled()).toBe(true)
    expect(await ui.dialog(page).getByText(/agent picker|reviews per plan/i).count()).toBe(0)

    await select.selectOption('thorough')
    await expectVisible(ui.dialog(page).getByText('For the risky changes'))
    await expectVisible(ui.dialog(page).getByText('claude-opus, agy-gemini, opencode'))
  })

  it('starts the same runs as the task page', async () => {
    const payloads: Record<string, unknown> = {}
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().includes('/actions/plan')) {
        const { projectId: _, expectedActivity: __, ...payload } = req.postDataJSON()
        payloads[new URL(req.url()).pathname.split('/')[3]!] = payload
      }
    })
    h.agents.auto = true
    const runs = (): number[] => [h.agents.count('propose'), h.agents.count('review')]

    const dialog = ui.dialog(page)
    await dialog.getByLabel('Task slug').fill('01-form')
    await dialog.getByLabel('Workflow', { exact: true }).selectOption('thorough')
    await expectVisible(dialog.getByText('server preview'))
    await expectVisible(dialog.getByText('9 subscription CLI run(s)'))
    await dialog.getByRole('button', { name: 'Create & start planning' }).click()
    await expectGone(dialog)
    await expect.poll(() => badge('01-form'), { timeout: 20_000 }).toBe('WORKBENCH_READY')
    expect(readManifest('01-form').workflow).toBe('thorough')
    expect(runs()).toEqual([3, 6])

    await h.api('POST', '/api/tasks', {
      projectId: h.alpha.id,
      slug: '02-page',
      workflow: 'thorough',
      briefContent: '# 02-page\n'
    })
    await h.goTo(page, h.task(h.alpha, '02-page'))
    await ui.button(page, 'Start planning').first().click()
    // The task page may ask to confirm the count in a sheet first.
    await expect.poll(() => badge('02-page'), { timeout: 20_000 }).toBe('WORKBENCH_READY')
    expect(runs()).toEqual([6, 12])
    expect(payloads['02-page']).toEqual(payloads['01-form'])
  })
})

describe('a New Task form whose planning did not start', () => {
  const FINE = { extends: 'plan-standard' }
  const withBugfix = (bugfix?: object): object => ({
    ...NO_CLARIFY,
    workflows: bugfix ? { bugfix } : {}
  })

  beforeEach(async () => {
    h = await Harness.start({ config: withBugfix(FINE) as Record<string, unknown> })
    page = await h.signIn()
    await ui.main(page).getByRole('button', { name: 'New task' }).click()
    const dialog = ui.dialog(page)
    await dialog.getByLabel('Task slug').fill('01-stuck')
    await dialog.getByLabel('Workflow', { exact: true }).selectOption('bugfix')
    h.net.fail(/^POST .*\/actions\/plan$/)
    await dialog.getByRole('button', { name: 'Create & start planning' }).click()
    await expectVisible(dialog.getByText(/was created, but planning has not started/))
    expect(readManifest('01-stuck').workflow).toBe('bugfix')
  })

  /** Changes the file on disk, as an editor would, and lets the page load it again. */
  const reconfigure = async (config: object): Promise<void> => {
    fs.writeFileSync(configFile(), JSON.stringify(config))
    await focusWindow(page)
  }

  const opensTheTaskButCannotPlan = async (): Promise<void> => {
    const dialog = ui.dialog(page)
    const start = dialog.getByRole('button', { name: 'Start planning', exact: true })
    await expect.poll(() => start.isDisabled()).toBe(true)
    await dialog.getByRole('button', { name: 'Open the task', exact: true }).click()
    await expectGone(dialog)
    await expect.poll(() => page.url()).toContain(h.task(h.alpha, '01-stuck'))
  }

  it('opens the task when its workflow has become unavailable', async () => {
    await reconfigure(
      withBugfix({ ...FINE, planning: { proposals: { agents: ['nobody'], blind: true } } })
    )
    await expectVisible(ui.dialog(page).getByText(/^Unavailable: .*nobody/))
    await opensTheTaskButCannotPlan()
  })

  it('opens the task when its workflow has been deleted', async () => {
    await reconfigure(withBugfix())
    await expectVisible(
      ui.dialog(page).getByText('Workflow "bugfix" is no longer defined in smartflows.json.')
    )
    await opensTheTaskButCannotPlan()
  })
})

describe('the Workflows settings', () => {
  beforeEach(async () => {
    h = await Harness.start()
    await h.createTask(h.alpha, '01-follows')
    page = await h.signIn()
    await h.goTo(page, `${h.home(h.alpha)}/settings?tab=workflows`)
  })

  it('adds, edits, renames and sets the default, blocks a removal and survives a reload', async () => {
    const main = ui.main(page)
    const save = async (): Promise<void> => {
      await ui.button(page, 'Save smartflows.json').click()
      await expectGone(main.getByText('Unsaved changes'))
    }

    await ui.button(page, 'New').click()
    await main.getByLabel('Name', { exact: true }).fill('bugfix')
    await main.getByLabel('Base preset', { exact: true }).selectOption('quick-build')
    await ui.button(page, 'Create workflow').click()
    await save()
    expect(readConfig().workflows).toEqual({ bugfix: { extends: 'quick-build' } })

    await main.getByLabel('Base preset (extends)').selectOption('plan-deep')
    await save()
    expect(readConfig().workflows.bugfix.extends).toBe('plan-deep')

    await ui.button(page, 'Rename').click()
    await main.getByLabel('New name').fill('hotfix')
    // The panel is above the card of the selected workflow, which has a button of that name too.
    await ui.button(page, 'Rename').first().click()
    await ui.button(page, 'Set as default').click()
    await expectVisible(main.getByText(/will affect 1 open task that follows the project/))
    await expectVisible(main.getByRole('status').getByText('01-follows'))
    await save()
    expect(readConfig().defaultWorkflow).toBe('hotfix')
    expect(Object.keys(readConfig().workflows)).toEqual(['hotfix'])

    await ui.button(page, 'Remove').click()
    await expectVisible(main.getByText(/Cannot remove hotfix while it is still referenced by/))
    expect(await ui.button(page, 'Remove workflow').isDisabled()).toBe(true)

    await page.reload()
    await expectVisible(main.getByRole('heading', { name: 'hotfix', exact: true }))
    await expectVisible(main.getByText('Default workflow', { exact: true }))
    expect(await main.getByLabel('Base preset (extends)').inputValue()).toBe('plan-deep')
    expect(await main.getByLabel('Default workflow', { exact: true }).inputValue()).toBe('hotfix')
    expect(await main.getByText('Unsaved changes').count()).toBe(0)
  })
})

describe('an agent that is not defined', () => {
  it('is shown in a workflow and can be removed', async () => {
    h = await Harness.start({
      config: {
        ...NO_CLARIFY,
        workflows: {
          haunted: {
            extends: 'plan-standard',
            planning: { proposals: { agents: ['ghost'], blind: true } }
          }
        }
      }
    })
    page = await h.signIn()
    await h.goTo(page, `${h.home(h.alpha)}/settings?tab=workflows`)
    const ghost = ui.button(page, 'ghost (not defined)')
    await expectVisible(ghost)

    // The list must not become empty, so a known agent comes first.
    await ui.button(page, 'claude-opus').click()
    await ghost.click()
    await expectGone(ghost)
    await ui.button(page, 'Save smartflows.json').click()
    await expectGone(ui.main(page).getByText('Unsaved changes'))

    expect(readConfig().workflows.haunted.planning.proposals.agents).toEqual(['claude-opus'])
    expect(fs.readFileSync(configFile(), 'utf-8')).not.toContain('ghost')
  })
})

describe('the workflow of a task', () => {
  it('shows its effects before it is changed', async () => {
    h = await Harness.start()
    writeSplitTask(h.taskDir(h.alpha, SLUG), [node('T01', 0)])
    // The fixture's context is a stub that the server refuses to show.
    fs.rmSync(path.join(h.taskDir(h.alpha, SLUG), 'data', '00-context.json'))
    page = await h.signIn()
    await h.goTo(page, h.task(h.alpha, SLUG))
    await page.getByRole('button', { name: 'Info', exact: true }).click()
    await page.getByRole('button', { name: 'Change', exact: true }).click()

    const dialog = ui.dialog(page)
    await dialog.getByLabel('Workflow', { exact: true }).selectOption('plan-deep')
    await expectVisible(dialog.getByText('Preview of effects'))
    await expectVisible(dialog.getByText('Becoming open'))
    await expectVisible(dialog.getByText('security (builtin:security)'))
    await expectVisible(dialog.getByText(/Existing approval will be withdrawn because/).first())
    expect(readManifest(SLUG).workflow).toBeUndefined()
    expect(readManifest(SLUG).approval.status).toBe('APPROVED')

    await dialog.getByRole('button', { name: 'Change workflow', exact: true }).click()
    await expectGone(dialog)
    expect(readManifest(SLUG).workflow).toBe('plan-deep')
    expect(readManifest(SLUG).approval).toBeUndefined()
  })

  it('can be recovered from "Needs your attention" when it is missing', async () => {
    h = await Harness.start({
      config: { ...NO_CLARIFY, workflows: { bugfix: { extends: 'plan-standard' } } }
    })
    await h.api('POST', '/api/tasks', {
      projectId: h.alpha.id,
      slug: '01-lost',
      workflow: 'bugfix',
      briefContent: '# 01-lost\n'
    })
    page = await h.signIn()
    const attention = page.getByRole('region', { name: 'Tasks needing your attention' })
    fs.writeFileSync(configFile(), JSON.stringify(NO_CLARIFY))
    await focusWindow(page)
    await expectVisible(attention.getByText('Missing workflow'))
    await expectVisible(attention.getByText('01-lost'))

    await attention.getByRole('button', { name: 'Change workflow' }).click()
    await ui.button(page, 'Change workflow').first().click()
    const dialog = ui.dialog(page)
    await expectVisible(dialog.getByText('Preview of effects'))
    await dialog.getByRole('button', { name: 'Change workflow', exact: true }).click()
    await expectGone(dialog)
    expect(readManifest('01-lost').workflow).toBeUndefined()

    await h.goTo(page, h.home(h.alpha))
    await expectVisible(ui.row(page, '01-lost'))
    await expectGone(page.getByText('Missing workflow'))
  })
})
