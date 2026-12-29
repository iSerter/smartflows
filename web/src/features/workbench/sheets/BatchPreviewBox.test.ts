import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BatchPreviewBox, confirmationNeed } from './BatchPreviewBox'

const base = { enabled: true, totalRuns: null, failed: false, serverRequires: undefined, threshold: 10 }

describe('confirmationNeed', () => {
  it('waits while the count is loading, and asks when it cannot be loaded', () => {
    expect(confirmationNeed(base)).toBe('wait')
    expect(confirmationNeed({ ...base, failed: true })).toBe('confirm')
    expect(confirmationNeed({ ...base, enabled: false })).toBe('none')
  })

  it('compares an estimate with the threshold until the server decides', () => {
    expect(confirmationNeed({ ...base, totalRuns: 10 })).toBe('none')
    expect(confirmationNeed({ ...base, totalRuns: 11 })).toBe('confirm')
    expect(confirmationNeed({ ...base, totalRuns: 11, serverRequires: false })).toBe('none')
    expect(confirmationNeed({ ...base, totalRuns: 3, serverRequires: true })).toBe('confirm')
  })
})

it('offers a confirmation when the preview failed', () => {
  const html = renderToStaticMarkup(
    createElement(BatchPreviewBox, {
      preview: null,
      error: 'Server not reachable',
      isEstimate: false,
      totalRuns: null,
      threshold: 10,
      requiresConfirmation: true,
      confirmed: false,
      onConfirmedChange: () => {}
    })
  )
  expect(html).toContain('Server not reachable')
  expect(html).toContain('without knowing its size')
})
