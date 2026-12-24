import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Harness, expectGone, expectVisible, setVisible, ui } from './harness'

/** Many tabs share one event stream. */

const SLUG = '01-first'
const TABS = 10

let h: Harness
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, SLUG)
  await h.signInQuietly()
})
afterEach(() => h.stop())

it(`keeps ${TABS} tabs working with one event stream`, async () => {
  const tabs: Page[] = []
  for (let i = 0; i < TABS; i++) tabs.push(await h.openTab({ background: true }))
  await Promise.all(tabs.map((tab) => expectVisible(ui.row(tab, SLUG), 5_000)))
  await h.action(h.alpha, SLUG, 'complete')
  await Promise.all(tabs.map((tab) => expectVisible(ui.row(tab, SLUG).getByText('Completed'))))
  expect(h.net.openEventStreams).toBe(1)
})

it(`keeps ${TABS} tabs working without SharedWorker when one is visible`, async () => {
  const tabs: Page[] = []
  for (let i = 0; i < TABS; i++) {
    const tab = await h.openTab({ noSharedWorker: true, background: true })
    await expectVisible(ui.row(tab, SLUG), 5_000)
    tabs.push(tab)
    if (i < TABS - 1) await setVisible(tab, false)
  }
  await expect.poll(() => h.net.openEventStreams).toBe(1)
  await h.action(h.alpha, SLUG, 'complete')
  await expectVisible(ui.row(tabs.at(-1)!, SLUG).getByText('Completed'))
  await setVisible(tabs[0]!, true)
  await expectVisible(ui.row(tabs[0]!, SLUG).getByText('Completed'))
})

it('loads the worker under the real CSP without violations', async () => {
  const tab = await h.openTab()
  const problems: string[] = []
  tab.on('console', (message) => message.type() === 'error' && problems.push(message.text()))
  await tab.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`CSP: ${e.violatedDirective} ${e.blockedURI}`)
    )
  })
  await tab.reload()
  await expectVisible(ui.row(tab, SLUG))
  expect(h.net.countAnswers(/^200 GET \/assets\/eventsWorker-[\w-]+\.js$/)).toBeGreaterThan(0)
  await expect.poll(() => h.net.openEventStreams).toBe(1)
  // The stream belongs to the worker, not to the page.
  const own = await tab.evaluate(() =>
    performance.getEntriesByType('resource').some((entry) => entry.name.endsWith('/api/events'))
  )
  expect(own).toBe(false)
  await h.action(h.alpha, SLUG, 'complete')
  await expectVisible(ui.row(tab, SLUG).getByText('Completed'))
  expect(problems).toEqual([])
})

it('opens its own stream when the worker does not load', async () => {
  h.net.fail(/^GET \/assets\/eventsWorker-/, 404)
  const tab = await h.openTab()
  await expectVisible(ui.row(tab, SLUG))
  await expect.poll(() => h.net.openEventStreams).toBe(1)
  await h.action(h.alpha, SLUG, 'complete')
  await expectVisible(ui.row(tab, SLUG).getByText('Completed'))
})

describe('with three tabs', () => {
  let tabs: Page[]
  beforeEach(async () => {
    tabs = [await h.openTab(), await h.openTab(), await h.openTab({ hash: h.task(h.alpha, SLUG) })]
    await Promise.all(tabs.slice(0, 2).map((tab) => expectVisible(ui.row(tab, SLUG))))
    await ui.button(tabs[2]!, 'Edit').first().click()
    await tabs[2]!.getByLabel(/^Markdown editor/).fill('# My draft\n')
    await expect.poll(() => h.net.openEventStreams).toBe(1)
  })

  it('reconnects once after a server restart', async () => {
    const connections = () => h.net.countAnswers(/^200 GET \/api\/events/)
    const before = connections()
    await h.restartServer()
    await expect.poll(connections, { timeout: 15_000 }).toBe(before + 1)
    await h.action(h.alpha, SLUG, 'complete')
    await Promise.all(
      tabs.slice(0, 2).map((tab) => expectVisible(ui.row(tab, SLUG).getByText('Completed')))
    )
    expect(connections()).toBe(before + 1)
  })

  it('asks every tab to sign in after one probe, and one sign-in is enough', async () => {
    const probes = () => h.net.countAnswers(/^\d+ GET \/api\/session\/status/)
    const before = probes()
    await h.restartServer({ newToken: true })
    const sheet = (tab: Page) => tab.getByRole('dialog', { name: /^Session expired/ })
    await Promise.all(tabs.map((tab) => expectVisible(sheet(tab), 15_000)))
    expect(probes()).toBe(before + 1)

    await tabs[0]!.getByLabel('Server token').fill(h.token)
    await tabs[0]!.getByRole('button', { name: 'Establish local session' }).click()
    await Promise.all(tabs.map((tab) => expectGone(sheet(tab))))
    expect(await tabs[2]!.getByLabel(/^Markdown editor/).inputValue()).toBe('# My draft\n')
    await expect.poll(() => h.net.openEventStreams).toBe(1)
    await h.action(h.alpha, SLUG, 'complete')
    await expectVisible(ui.row(tabs[1]!, SLUG).getByText('Completed'))
  })
})
