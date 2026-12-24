import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Harness, expectGone, expectVisible, focusWindow, ui } from './harness'

/** Loading, empty and failed are three different states. */

let h: Harness
let page: Page
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, '01-first', '# The first brief\n')
  await h.createTask(h.beta, '01-first')
  page = await h.signIn()
  await expectVisible(ui.row(page, '01-first'))
})
afterEach(() => h.stop())

it('shows a failed task list as an error and recovers with Retry', async () => {
  const failing = h.net.fail(new RegExp(`^GET /api/tasks\\?projectId=${h.beta.id}`))
  await h.goTo(page, h.home(h.beta))
  await expectVisible(ui.main(page).getByRole('heading', { name: 'beta' }))
  await expectVisible(ui.main(page).getByText('Simulated failure'), 2_000)
  expect(await page.getByText('Create your first planning task').count()).toBe(0)
  failing.stop()
  await ui.button(page, 'Retry').click()
  await expectVisible(ui.row(page, '01-first'))
})

it('keeps the list on screen when a refresh fails', async () => {
  const failing = h.net.fail(/^GET \/api\/tasks\?/)
  await focusWindow(page)
  await expectVisible(ui.main(page).getByText('Could not refresh. Showing the last loaded state.'))
  await expectVisible(ui.row(page, '01-first'))
  failing.stop()
  await ui.button(page, 'Retry').click()
  await expectGone(page.getByText(/^Could not refresh/))
})

it('says that the health check failed instead of reporting good health', async () => {
  const failing = h.net.fail(/^GET \/api\/alerts\?/)
  await h.goTo(page, h.home(h.beta))
  await expectVisible(ui.main(page).getByText('Could not check system health'))
  expect(await page.getByText('All systems healthy').count()).toBe(0)
  await expectVisible(ui.row(page, '01-first'))
  failing.stop()
  await ui.button(page, 'Retry').click()
  await expectGone(page.getByText('Could not check system health'))
})

it('says that the repository list failed and recovers with Retry', async () => {
  const failing = h.net.fail(/^GET \/api\/projects$/)
  const tab = await h.openTab()
  await expectVisible(tab.getByText('Could not load the repository list'))
  failing.stop()
  await tab.getByRole('button', { name: 'Retry', exact: true }).click()
  await expectGone(tab.getByText('Could not load the repository list'))
  await expectVisible(ui.main(tab).getByRole('heading', { name: 'alpha' }))
})

describe('with the brief open in the editor', () => {
  const editor = () => page.getByLabel(/^Markdown editor/)
  const brief = () => path.join(h.taskDir(h.alpha, '01-first'), '00-task-brief.md')
  beforeEach(async () => {
    await h.goTo(page, h.task(h.alpha, '01-first'))
    await ui.button(page, 'Edit').first().click()
    await expectVisible(editor())
  })

  it('leaves a deleted task, but never while there are unsaved edits', async () => {
    await editor().fill('# My draft\n')
    fs.rmSync(h.taskDir(h.alpha, '01-first'), { recursive: true })
    await focusWindow(page)
    await expectVisible(ui.main(page).getByText('This task no longer exists on disk'))
    expect(await editor().inputValue()).toBe('# My draft\n')

    page.on('dialog', (d) => void d.accept())
    await ui.button(page, 'Cancel').click()
    await expect.poll(() => page.url()).toMatch(new RegExp(`${h.home(h.alpha)}$`))
  })

  it('keeps a draft when the user leaves at once, but no saved one', async () => {
    // All in one step, so that nothing waits for the 300 ms of the normal write.
    await editor().fill('# My draft\n')
    await h.goTo(page, h.home(h.alpha))
    await expectVisible(ui.row(page, '01-first'))
    await h.goTo(page, h.task(h.alpha, '01-first'))
    await ui.button(page, 'Edit').first().click()
    await expect.poll(() => editor().inputValue()).toBe('# My draft\n')

    await ui.button(page, 'Save (⌘S)').click()
    await expectVisible(ui.main(page).getByRole('heading', { name: 'My draft' }))
    expect(fs.readFileSync(brief(), 'utf-8')).toBe('# My draft\n')
    const drafts = await page.evaluate(() =>
      Object.keys(sessionStorage).filter((key) => key.startsWith('sf.draft.'))
    )
    expect(drafts).toEqual([])
  })
})
