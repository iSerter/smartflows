import { afterEach, beforeEach, expect, it } from 'vitest'
import { Harness, expectVisible, ui } from './harness'

let h: Harness
beforeEach(async () => {
  h = await Harness.start()
})
afterEach(() => h.stop())

it('signs in, shows Home and opens a task', async () => {
  await h.createTask(h.alpha, '01-first', '# The first brief\n')
  const page = await h.signIn()
  expect(page.url()).not.toContain('token')
  await expectVisible(ui.row(page, '01-first').getByText('Draft'))
  await ui.sidebarTask(page, '01-first').click()
  await expectVisible(ui.main(page).getByRole('heading', { name: 'The first brief' }))
  await expectVisible(ui.button(page, 'Start planning'))
})
