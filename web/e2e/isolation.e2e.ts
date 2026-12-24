import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Harness, expectGone, expectVisible, ui, type NetworkRule } from './harness'

/** Data of one task or repository never appears under the URL of another. */

let h: Harness
let page: Page
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, '01-first', '# The first brief\n')
  await h.createTask(h.alpha, '02-second', '# The second brief\n')
  await h.createTask(h.beta, '09-other', '# The other brief\n')
  await h.action(h.alpha, '01-first', 'complete')
  page = await h.signIn()
})
afterEach(() => h.stop())

describe('with the first task open', () => {
  beforeEach(async () => {
    await h.goTo(page, h.task(h.alpha, '01-first'))
    await expectVisible(ui.main(page).getByRole('heading', { name: 'The first brief' }))
    await expectVisible(ui.button(page, 'Reopen task'))
  })

  describe('and a slow second task', () => {
    let slow: NetworkRule
    beforeEach(async () => {
      slow = h.net.delay(/^GET \/api\/tasks\/02-second\?/)
      await ui.sidebarTask(page, '02-second').click()
      await expect.poll(() => slow.hits).toBeGreaterThan(0)
    })

    it.fails('shows nothing of the first task under the URL of the second', async () => {
      expect(page.url()).toContain('/t/02-second')
      expect(await ui.main(page).innerText()).not.toContain('The first brief')
      expect(await ui.button(page, 'Reopen task').count()).toBe(0)
      slow.stop()
      await expectVisible(ui.main(page).getByRole('heading', { name: 'The second brief' }))
      await expectVisible(ui.button(page, 'Start planning'))
    })

    it.fails('stops the loading bar when the user leaves the slow task', async () => {
      await expectVisible(ui.loadingBar(page))
      await ui.sidebar(page).getByRole('button', { name: 'Home', exact: true }).click()
      await expectVisible(ui.row(page, '01-first'))
      await expectGone(ui.loadingBar(page), 3_000)
    })
  })

  describe('and a second task that fails to load', () => {
    let failing: NetworkRule
    beforeEach(async () => {
      failing = h.net.fail(/^GET \/api\/tasks\/02-second\?/)
      await ui.sidebarTask(page, '02-second').click()
      await expect.poll(() => failing.hits).toBeGreaterThan(0)
    })

    it.fails('shows the error and recovers with Retry', async () => {
      await expectVisible(ui.main(page).getByText('Simulated failure'), 2_000)
      expect(page.url()).toContain('/t/02-second')
      expect(await ui.main(page).innerText()).not.toContain('The first brief')
      failing.stop()
      await ui.button(page, 'Retry').click()
      await expectVisible(ui.main(page).getByRole('heading', { name: 'The second brief' }))
    })
  })

  it.fails('closes an open sheet when browser back leads to another task', async () => {
    await h.goTo(page, h.task(h.alpha, '02-second'))
    await expectVisible(ui.main(page).getByRole('heading', { name: 'The second brief' }))
    await ui.button(page, '+ Proposal').click()
    await ui.dialog(page).getByLabel('Optional focus notes').fill('Only for the second task')
    await page.goBack()
    await expectVisible(ui.main(page).getByRole('heading', { name: 'The first brief', includeHidden: true }))
    await expectGone(ui.dialog(page), 2_000)
  })
})

describe('with a slow second repository', () => {
  let slow: NetworkRule
  beforeEach(async () => {
    await expectVisible(ui.row(page, '01-first'))
    slow = h.net.delay(new RegExp(`^GET /api/tasks\\?projectId=${h.beta.id}`))
    await h.goTo(page, h.home(h.beta))
    await expect.poll(() => slow.hits).toBeGreaterThan(0)
  })

  it.fails('shows no task of the first repository under the name of the second', async () => {
    await expectVisible(ui.main(page).getByRole('heading', { name: 'beta' }))
    expect(await page.getByText('01-first').count()).toBe(0)
    expect(await page.getByText('Create your first planning task').count()).toBe(0)
    slow.stop()
    await expectVisible(ui.row(page, '09-other'))
  })
})
