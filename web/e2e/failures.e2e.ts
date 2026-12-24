import type { Page } from 'playwright'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Harness, expectVisible, ui, type NetworkRule } from './harness'

/** Loading, empty and failed are three different states. */

let h: Harness
let page: Page
let failing: NetworkRule
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.beta, '01-first')
  page = await h.signIn()
  failing = h.net.fail(new RegExp(`^GET /api/tasks\\?projectId=${h.beta.id}`))
  await h.goTo(page, h.home(h.beta))
  await expect.poll(() => failing.hits).toBeGreaterThan(0)
  await expectVisible(ui.main(page).getByRole('heading', { name: 'beta' }))
})
afterEach(() => h.stop())

it.fails('shows a failed task list as an error and recovers with Retry', async () => {
  await expectVisible(ui.main(page).getByText('Simulated failure'), 2_000)
  expect(await page.getByText('Create your first planning task').count()).toBe(0)
  failing.stop()
  await ui.button(page, 'Retry').click()
  await expectVisible(ui.row(page, '01-first'))
})
