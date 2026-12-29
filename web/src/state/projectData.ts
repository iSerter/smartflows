import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import type { DoctorAlert, WorkflowCatalogEntryWire } from '../../../src/schemas/wireTypes'
import type { ProjectEntry, TaskSummaryItem, UnreadableTaskWire } from '../api'
import { sortAlerts, summarizeAlerts } from '../model/alertsModel'
import {
  alertsQuery,
  configQuery,
  errorMessage,
  projectsQuery,
  queryClient,
  recheckAlerts,
  tasksQuery
} from './queries'
import { liveSync } from './sync'

const NO_PROJECTS: ProjectEntry[] = []
const NO_WORKFLOWS: WorkflowCatalogEntryWire[] = []

export interface ProjectData {
  projects: ProjectEntry[]
  defaultProjectId: string
  projectsLoaded: boolean
  projectsError: string | null
  /** Null until the list has loaded once. An error can come with data from before. */
  tasks: TaskSummaryItem[] | null
  tasksError: string | null
  unreadableTasks: UnreadableTaskWire[]
  config: any | null
  workflows: WorkflowCatalogEntryWire[]
  /** Null until the first check has answered. */
  alerts: DoctorAlert[] | null
  alertsError: string | null
  criticalCount: number
  projectUnavailable: boolean
  retryProjects: () => void
  retryTasks: () => void
  recheckAlerts: () => void
}

export function useProjectData(authReady: boolean, pid: string): ProjectData {
  const enabled = authReady && pid !== ''
  const projects = useQuery({ ...projectsQuery(), enabled: authReady })
  const tasks = useQuery({ ...tasksQuery(pid), enabled })
  const config = useQuery({ ...configQuery(pid), enabled })
  const alerts = useQuery({ ...alertsQuery(pid), enabled })

  const sortedAlerts = useMemo(
    () => (alerts.data ? sortAlerts(alerts.data.alerts ?? []) : null),
    [alerts.data]
  )
  const tasksError = errorMessage(tasks.error)

  return {
    projects: projects.data?.projects ?? NO_PROJECTS,
    defaultProjectId: projects.data?.defaultProjectId ?? '',
    projectsLoaded: projects.data !== undefined,
    projectsError: errorMessage(projects.error),
    tasks: tasks.data?.tasks ?? null,
    tasksError,
    unreadableTasks: tasks.data?.unreadable ?? [],
    config: config.data?.effective ?? null,
    workflows: config.data?.workflows ?? NO_WORKFLOWS,
    alerts: sortedAlerts,
    alertsError: errorMessage(alerts.error),
    criticalCount: summarizeAlerts(sortedAlerts ?? []).critical,
    projectUnavailable: /does not exist|ENOENT/i.test(tasksError ?? errorMessage(config.error) ?? ''),
    retryProjects: useCallback(() => void liveSync.refetchProjects(), []),
    retryTasks: useCallback(() => void liveSync.refetchProject(pid), [pid]),
    recheckAlerts: useCallback(() => void recheckAlerts(queryClient, pid), [pid])
  }
}
