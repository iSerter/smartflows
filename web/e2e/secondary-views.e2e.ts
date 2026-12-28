import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createEngineAt, createGuestDriver } from '../../src/engine/implementation/testing/engineKit'
import { node, writeSplitTask } from '../../src/engine/implementation/testing/fixtures'
import { SLUG } from '../../src/engine/implementation/testing/landingFixture'
import {
  Harness,
  NO_CLARIFY,
  expectGone,
  expectVisible,
  focusWindow,
  ui,
  type TestRepo
} from './harness'

/** Settings, Doctor, GitHub and the changes of a subtask follow the same rules as the task page. */

let h: Harness
let page: Page
afterEach(() => h.stop())

const settings = (repo: TestRepo, tab: string): string => `${h.home(repo)}/settings?tab=${tab}`
const configFile = (repo: TestRepo): string => path.join(repo.dir, 'smartflows.json')

describe('settings', () => {
  beforeEach(async () => {
    h = await Harness.start()
    page = await h.signIn()
  })

  it('never shows a slow Doctor probe of one repository in another', async () => {
    const ofAlpha = h.net.delay(new RegExp(`^GET /api/doctor\\?projectId=${h.alpha.id}`))
    const ofBeta = h.net.delay(new RegExp(`^GET /api/doctor\\?projectId=${h.beta.id}`))
    await h.goTo(page, settings(h.alpha, 'doctor'))
    await expect.poll(() => ofAlpha.hits).toBe(1)
    await h.goTo(page, settings(h.beta, 'doctor'))
    await expect.poll(() => ofBeta.hits).toBe(1)
    ofAlpha.stop()
    await page.waitForTimeout(1_000)
    await expectVisible(ui.button(page, 'Probing…'))
    expect(await page.getByText(/All roles callable|Attention needed/).count()).toBe(0)
    ofBeta.stop()
    await expectVisible(ui.button(page, 'Re-probe'), 15_000)
    await expectVisible(page.getByText(/All roles callable|Attention needed/))
  })

  it('shows a failed GitHub status and recovers with Retry', async () => {
    const failing = h.net.fail(/^GET \/api\/github\/status/)
    await h.goTo(page, settings(h.alpha, 'github'))
    await expectVisible(ui.main(page).getByText('Could not load the GitHub status'))
    failing.stop()
    await ui.button(page, 'Retry').click()
    await expectGone(page.getByText('Could not load the GitHub status'))
  })

  describe('with the raw config open', () => {
    const editor = () => page.getByLabel('Raw smartflows.json editor')
    const writeConfig = (config: object): void =>
      fs.writeFileSync(configFile(h.alpha), JSON.stringify(config))
    beforeEach(async () => {
      await h.goTo(page, settings(h.alpha, 'json'))
      await expect.poll(() => editor().inputValue()).toContain('plan-standard')
    })

    it('adopts a changed file while there are no edits', async () => {
      writeConfig({ ...NO_CLARIFY, preset: 'plan-deep' })
      await focusWindow(page)
      await expect.poll(() => editor().inputValue()).toContain('plan-deep')
      expect(await page.getByText('Unsaved changes').count()).toBe(0)
    })

    it('keeps unsaved edits when the file changes, and saves them without a warning', async () => {
      const mine = JSON.stringify({ ...NO_CLARIFY, safety: { confirmBatchAboveRuns: 7 } }, null, 2)
      await editor().fill(mine)
      writeConfig({ ...NO_CLARIFY, preset: 'plan-deep' })
      await focusWindow(page)
      await expectVisible(page.getByText('smartflows.json changed on disk.'))
      expect(await editor().inputValue()).toBe(mine)

      await ui.button(page, 'Keep my edits').click()
      await ui.button(page, 'Save smartflows.json').click()
      await expectVisible(page.getByText('Configuration saved'))
      await focusWindow(page)
      await page.waitForTimeout(1_200)
      expect(await page.getByText('smartflows.json changed on disk.').count()).toBe(0)
      expect(await page.getByText('Unsaved changes').count()).toBe(0)
      expect(JSON.parse(fs.readFileSync(configFile(h.alpha), 'utf-8'))).toMatchObject({
        safety: { confirmBatchAboveRuns: 7 }
      })
    })
  })
})

describe('the changes of a subtask', () => {
  beforeEach(async () => {
    h = await Harness.start({
      config: {
        ...NO_CLARIFY,
        git: { autoCommit: false },
        implementation: {
          enabled: true,
          codeReviewPasses: [],
          integrationReviewPasses: [],
          sandbox: { backend: 'fake' }
        }
      }
    })
    writeSplitTask(h.taskDir(h.alpha, SLUG), [node('T01', 0)])
    // The fixture's context is a stub that the server refuses to show.
    fs.rmSync(path.join(h.taskDir(h.alpha, SLUG), 'data', '00-context.json'))
    // A real build with a fake sandbox.
    const driver = createGuestDriver({}, [])
    const { engine } = createEngineAt({ repo: h.alpha.dir, homeDir: h.homeDir }, driver)
    await engine.runImplement({ slug: SLUG })
    page = await h.signIn()
    await h.goTo(page, `${h.task(h.alpha, SLUG)}?doc=dag`)
    await ui.button(page, 'View diff').first().click()
  })

  it('update while they are open, and stay when a refresh fails', async () => {
    const dialog = ui.dialog(page)
    await expectVisible(dialog.getByText('src/T01.ts'))
    const url = /^GET .*\/implementation\/diff\?/
    const diff = [
      'diff --git a/src/later.ts b/src/later.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/later.ts',
      '@@ -0,0 +1 @@',
      '+later',
      ''
    ].join('\n')
    const changed = h.net.fail(url, 200, { ok: true, subtaskId: 'T01', diff, truncated: false })
    await focusWindow(page)
    await expectVisible(dialog.getByText('src/later.ts'))
    changed.stop()

    h.net.fail(url)
    await page.waitForTimeout(1_000)
    await focusWindow(page)
    await expectVisible(dialog.getByText('Could not refresh. Showing the last loaded state.'))
    await expectVisible(dialog.getByText('src/later.ts'))
  })
})

describe('a build on this machine', () => {
  it('starts only after the user has read and confirmed the notice', async () => {
    h = await Harness.start({
      config: { ...NO_CLARIFY, implementation: { enabled: true, sandbox: { backend: 'local' } } }
    })
    writeSplitTask(h.taskDir(h.alpha, SLUG), [node('T01', 0)])
    fs.rmSync(path.join(h.taskDir(h.alpha, SLUG), 'data', '00-context.json'))
    const { engine } = createEngineAt(
      { repo: h.alpha.dir, homeDir: h.homeDir },
      createGuestDriver({}, [])
    )
    page = await h.signIn()
    // The server must not get this request, because it would start real CLIs.
    const start = h.net.fail(/^POST .*\/actions\/implement/)
    await h.goTo(page, `${h.task(h.alpha, SLUG)}?doc=dag`)
    await ui.button(page, 'Run subtask').first().click()

    const dialog = ui.dialog(page)
    await expectVisible(dialog.getByText(/builds directly on this machine, without a sandbox/))
    const button = dialog.getByRole('button', { name: 'Start build' })
    expect(await button.isDisabled()).toBe(true)
    expect(engine.getMissingLocalConsent(SLUG)).not.toBeNull()

    await dialog.getByRole('checkbox', { name: /may be built on this machine/ }).check()
    await button.click()
    await expect.poll(() => start.hits).toBe(1)
    expect(engine.getMissingLocalConsent(SLUG)).toBeNull()
  })
})
