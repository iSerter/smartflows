import { describe, expect, it } from 'vitest'
import type { DoctorAlert } from '../../../src/schemas/wireTypes'
import {
  alertPresentation,
  doctorLink,
  sortAlerts,
  summarizeAlerts
} from './alertsModel'

describe('alertsModel', () => {
  const sample: DoctorAlert[] = [
    { id: 'z-info', severity: 'info', source: 'server', title: 'Info', detail: 'd' },
    { id: 'b-crit', severity: 'critical', source: 'agent', title: 'Crit B', detail: 'd' },
    { id: 'a-warn', severity: 'warning', source: 'github', title: 'Warn A', detail: 'd' },
    { id: 'a-crit', severity: 'critical', source: 'github', title: 'Crit A', detail: 'd' }
  ]

  it('sorts alerts by severity then by id', () => {
    expect(sortAlerts(sample).map((a) => a.id)).toEqual([
      'a-crit',
      'b-crit',
      'a-warn',
      'z-info'
    ])
  })

  it('summarizes counts and maps presentation tones', () => {
    expect(summarizeAlerts(sample)).toEqual({ critical: 2, warning: 1, info: 1 })
    expect(alertPresentation('critical').tone).toBe('danger')
    expect(alertPresentation('warning').tone).toBe('attention')
    expect(alertPresentation('info').tone).toBe('info')
  })

  it('formats Doctor deep link via formatRoute', () => {
    expect(doctorLink('proj-1')).toBe('#/p/proj-1/settings?tab=doctor')
  })
})
