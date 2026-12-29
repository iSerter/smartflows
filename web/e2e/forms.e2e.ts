import type { Page } from 'playwright'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Harness, expectGone, expectVisible, ui } from './harness'

/** Background updates never change what the user typed or selected. */

let h: Harness
let page: Page
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, '01-first')
  page = await h.signIn()
  await ui.main(page).getByRole('button', { name: 'New task' }).click()
  await ui.dialog(page).getByLabel('Workflow', { exact: true }).selectOption('plan-deep')
  await ui.dialog(page).getByLabel('Task slug').fill('02-mine')
})
afterEach(() => h.stop())

it('keeps the chosen preset while another task changes', async () => {
  await h.action(h.alpha, '01-first', 'complete')
  await expectVisible(page.getByRole('main', { includeHidden: true }).getByText('Completed'))
  // The rest of the refetch, which brought a new config object.
  await page.waitForLoadState('networkidle').catch(() => {})
  const dialog = ui.dialog(page)
  expect(await dialog.getByLabel('Task slug').inputValue()).toBe('02-mine')
  expect(await dialog.getByLabel('Workflow', { exact: true }).inputValue()).toBe('plan-deep')
})

it('does not create the task again when only the start of planning failed', async () => {
  const dialog = ui.dialog(page)
  const failing = h.net.fail(/^POST \/api\/tasks\/02-mine\/actions\/plan/)
  // Deep planning has more runs than the limit, so it needs a confirmation.
  const confirm = dialog.getByRole('checkbox', { name: /^I confirm/ })
  await expectVisible(dialog.getByText('server preview'))
  if (await confirm.count()) await confirm.check()
  await dialog.getByRole('button', { name: 'Create & start planning' }).click()
  await expectVisible(dialog.getByText(/^The task 02-mine was created/))
  failing.stop()
  await dialog.getByRole('button', { name: 'Start planning', exact: true }).click()
  await expectGone(dialog)
  expect(page.url()).toContain('/t/02-mine')
  // A task that names plan-deep does not get the project's Clarify override.
  await h.agents.waiting('clarify', 1)
  await expectVisible(ui.button(page, 'Watch live'))
  expect(h.net.countAnswers(/ POST \/api\/tasks$/)).toBe(1)
})
