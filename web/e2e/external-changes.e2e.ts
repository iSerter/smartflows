import fs from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Harness, expectVisible, focusWindow, ui } from './harness'

/** Changes from an IDE, the API or a `--direct` run reach the open page. */

const SLUG = '01-first'

let h: Harness
let page: Page
beforeEach(async () => {
  h = await Harness.start()
  await h.createTask(h.alpha, SLUG, '# The first brief\n')
  page = await h.signIn()
  await h.goTo(page, h.task(h.alpha, SLUG))
  await expectVisible(ui.main(page).getByRole('heading', { name: 'The first brief' }))
})
afterEach(() => h.stop())

const writeBrief = (text: string): void =>
  fs.writeFileSync(path.join(h.taskDir(h.alpha, SLUG), '00-task-brief.md'), text)

it('shows a brief that was edited on disk', async () => {
  writeBrief('# Edited in an IDE\n')
  await expectVisible(ui.main(page).getByRole('heading', { name: 'Edited in an IDE' }), 3_000)
})

it('shows a run that was started with --direct', async () => {
  const run = h.directEngine(h.alpha).runPropose({ slug: SLUG, agents: ['claude-opus'] })
  const [held] = await h.agents.waiting('propose', 1)
  await expectVisible(ui.button(page, 'Watch live'), 3_000)
  held!.release()
  await run
  await expectVisible(ui.button(page, 'Synthesize master plan'), 3_000)
})

describe('with the notes open', () => {
  beforeEach(async () => {
    await page.getByRole('button', { name: 'Notes', exact: true }).click()
    await expectVisible(page.getByText('No human notes yet'))
  })

  it('shows a note that was added through the API', async () => {
    await h.api('POST', `/api/tasks/${SLUG}/notes`, { projectId: h.alpha.id, text: 'From elsewhere' })
    await expectVisible(page.getByText('From elsewhere'), 3_000)
  })
})

describe('with an unsaved draft', () => {
  beforeEach(async () => {
    await ui.button(page, 'Edit').first().click()
    await page.getByLabel(/^Markdown editor/).fill('# My draft\n')
  })

  it('keeps the draft and shows the conflict when the file changes on disk', async () => {
    writeBrief('# Edited in an IDE\n')
    await expectVisible(page.getByText('This file changed on disk'), 3_000)
    expect(await page.getByLabel(/^Markdown editor/).inputValue()).toBe('# My draft\n')
    await ui.button(page, 'Save (⌘S)').click()
    await expectVisible(page.getByRole('heading', { name: /^Save blocked/ }))
    expect(fs.readFileSync(path.join(h.taskDir(h.alpha, SLUG), '00-task-brief.md'), 'utf-8')).toBe(
      '# Edited in an IDE\n'
    )
  })
})

describe('without the file watcher', () => {
  beforeEach(async () => {
    await h.stop()
    h = await Harness.start({ server: { watchFiles: false } })
    await h.createTask(h.alpha, SLUG, '# The first brief\n')
    page = await h.signIn()
    await h.goTo(page, h.task(h.alpha, SLUG))
    await expectVisible(ui.main(page).getByRole('heading', { name: 'The first brief' }))
  })

  it('shows a brief edited on disk when the window gets focus', async () => {
    writeBrief('# Edited in an IDE\n')
    const edited = ui.main(page).getByRole('heading', { name: 'Edited in an IDE' })
    await page.waitForTimeout(1_500)
    expect(await edited.count()).toBe(0)
    await focusWindow(page)
    await expectVisible(edited, 3_000)
  })
})
