import type { Page } from 'playwright'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { Harness, expectVisible, setVisible, ui } from './harness'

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

it.fails(`keeps ${TABS} tabs working with one event stream`, async () => {
  const tabs: Page[] = []
  for (let i = 0; i < TABS; i++) tabs.push(await h.openTab({ background: true }))
  await Promise.all(tabs.map((tab) => expectVisible(ui.row(tab, SLUG), 5_000)))
  await h.action(h.alpha, SLUG, 'complete')
  await Promise.all(tabs.map((tab) => expectVisible(ui.row(tab, SLUG).getByText('Completed'))))
  expect(h.net.openEventStreams).toBe(1)
})

it.fails(`keeps ${TABS} tabs working without SharedWorker when one is visible`, async () => {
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

it.todo('loads the worker under the real CSP without violations')
