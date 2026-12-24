import { afterEach, beforeEach, expect, it } from 'vitest'
import { Harness, expectVisible, ui } from './harness'

/** An open page costs nothing while nothing happens. */

/** Set `SMARTFLOWS_IDLE_SECONDS=300` for the long check before a release. */
const IDLE_MS = Number(process.env.SMARTFLOWS_IDLE_SECONDS ?? 20) * 1_000

let h: Harness
beforeEach(async () => {
  h = await Harness.start()
  const gamma = h.addRepo('gamma')
  await h.api('POST', '/api/projects', { path: gamma.dir })
  for (const repo of [h.alpha, h.beta, gamma]) await h.createTask(repo, '01-first')
})
afterEach(() => h.stop())

it('asks the server for no task again while the page is idle', async () => {
  const page = await h.signIn()
  await expectVisible(ui.row(page, '01-first'))
  await h.goTo(page, h.task(h.alpha, '01-first'))
  await expectVisible(ui.button(page, 'Start planning'))
  await page.waitForTimeout(2_000)

  const before = h.net.requests.length
  await page.waitForTimeout(IDLE_MS)
  const requests = h.net.requests.slice(before)
  console.log(`${requests.length} requests in ${IDLE_MS / 1_000} idle seconds`, requests)
  expect(requests.filter((line) => line.includes('/api/tasks'))).toEqual([])
}, IDLE_MS + 45_000)
