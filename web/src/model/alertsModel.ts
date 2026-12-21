import {
  alertSeverityRank,
  type DoctorAlert,
  type DoctorAlertSeverity
} from '../../../src/schemas/wireTypes'
import { formatRoute } from '../lib/router'
import type { SemanticTone } from './taskPresentation'

export function sortAlerts(alerts: DoctorAlert[]): DoctorAlert[] {
  return [...alerts].sort((a, b) => {
    const diff = alertSeverityRank(a.severity) - alertSeverityRank(b.severity)
    return diff !== 0 ? diff : a.id.localeCompare(b.id)
  })
}

export function summarizeAlerts(alerts: DoctorAlert[]): {
  critical: number
  warning: number
  info: number
} {
  let critical = 0
  let warning = 0
  let info = 0
  for (const a of alerts) {
    if (a.severity === 'critical') critical += 1
    else if (a.severity === 'warning') warning += 1
    else info += 1
  }
  return { critical, warning, info }
}

export function alertPresentation(sev: DoctorAlertSeverity): {
  tone: SemanticTone
  icon: 'alert-octagon' | 'alert-triangle' | 'info'
  label: string
} {
  switch (sev) {
    case 'critical':
      return { tone: 'danger', icon: 'alert-octagon', label: 'Critical' }
    case 'warning':
      return { tone: 'attention', icon: 'alert-triangle', label: 'Warning' }
    case 'info':
      return { tone: 'info', icon: 'info', label: 'Info' }
  }
}

export function doctorLink(projectId: string): string {
  return formatRoute({ kind: 'settings', projectId, tab: 'doctor' })
}
