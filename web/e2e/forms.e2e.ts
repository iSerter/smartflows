import type { Page } from 'playwright'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Harness, expectVisible, ui } from './harness'

/** Background updates never change what the user typed or selected. */

let h: Harness
let page: Page
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, '01-first')
  page = await h.signIn()
  await ui.main(page).getByRole('button', { name: 'New task' }).click()
  await ui.dialog(page).getByLabel('Workflow preset').selectOption('plan-deep')
  await ui.dialog(page).getByLabel('Task slug').fill('02-mine')
})
afterEach(() => h.stop())

it.fails('keeps the chosen preset while another task changes', async () => {
  await h.action(h.alpha, '01-first', 'complete')
  await expectVisible(page.getByRole('main', { includeHidden: true }).getByText('Completed'))
  // The rest of the refetch, which brought a new config object.
  await page.waitForLoadState('networkidle').catch(() => {})
  const dialog = ui.dialog(page)
  expect(await dialog.getByLabel('Task slug').inputValue()).toBe('02-mine')
  expect(await dialog.getByLabel('Workflow preset').inputValue()).toBe('plan-deep')
})
