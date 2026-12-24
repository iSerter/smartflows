import { useCallback, useEffect, useRef, useState } from 'react'
import type { DoctorAlert } from '../../../src/schemas/wireTypes'
import {
  fetchAlerts,
  fetchConfig,
  fetchProjects,
  fetchTasks,
  type ProjectEntry,
  type TaskSummaryItem,
  type UnreadableTaskWire
} from '../api'
import { sortAlerts, summarizeAlerts } from '../model/alertsModel'

export interface ProjectDataState {
  projects: ProjectEntry[]
  defaultProjectId: string
  projectsLoaded: boolean
  tasks: TaskSummaryItem[]
  unreadableTasks: UnreadableTaskWire[]
  config: any | null
  rawConfig: any | null
  alerts: DoctorAlert[]
  criticalCount: number
  loading: boolean
  refreshing: boolean
  error: string | null
  projectUnavailable: boolean
}

export function useProjectData(authReady: boolean, activeProjectId: string) {
  const [projects, setProjects] = useState<ProjectEntry[]>([])
  const [defaultProjectId, setDefaultProjectId] = useState<string>('')
  const [projectsLoaded, setProjectsLoaded] = useState(false)

  const [tasks, setTasks] = useState<TaskSummaryItem[]>([])
  const [unreadableTasks, setUnreadableTasks] = useState<UnreadableTaskWire[]>([])
  const [config, setConfig] = useState<any | null>(null)
  const [rawConfig, setRawConfig] = useState<any | null>(null)
  const [alerts, setAlerts] = useState<DoctorAlert[]>([])
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [projectUnavailable, setProjectUnavailable] = useState(false)

  const seqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const committedProjectRef = useRef<string>('')

  const refreshProjects = useCallback(async () => {
    const res = await fetchProjects()
    setProjects(res.projects)
    setDefaultProjectId(res.defaultProjectId)
    setProjectsLoaded(true)
    return res
  }, [])

  const refreshProjectData = useCallback(
    async (projectId: string, opts?: { background?: boolean }) => {
      if (!projectId) return
      abortRef.current?.abort()
      const ac = new AbortController()
      abortRef.current = ac
      const seq = ++seqRef.current

      const isSwitch = committedProjectRef.current !== projectId
      if (!opts?.background && isSwitch) {
        setLoading(true)
      } else {
        setRefreshing(true)
      }

      try {
        // Alerts load in parallel and MUST never block task rendering if /api/alerts fails
        const alertsPromise = fetchAlerts(projectId, { signal: ac.signal })
          .then((res) => sortAlerts(res.alerts ?? []))
          .catch((err) => {
            if (!ac.signal.aborted) {
              console.warn('Alerts fetch failed (non-blocking):', err)
            }
            return [] as DoctorAlert[]
          })

        const [tasksRes, cfgRes, nextAlerts] = await Promise.all([
          fetchTasks(projectId, ac.signal),
          fetchConfig(projectId, ac.signal),
          alertsPromise
        ])
        if (ac.signal.aborted || seq !== seqRef.current) return
        committedProjectRef.current = projectId
        setTasks(tasksRes.tasks)
        setUnreadableTasks(tasksRes.unreadable)
        setConfig(cfgRes.effective)
        setRawConfig(cfgRes.raw)
        setAlerts(nextAlerts)
        setError(null)
        setProjectUnavailable(false)
      } catch (err: any) {
        if (ac.signal.aborted || seq !== seqRef.current) return
        const msg = err?.message ?? String(err)
        setError(msg)
        if (/does not exist|ENOENT/i.test(msg)) {
          setProjectUnavailable(true)
        }
      } finally {
        if (seq === seqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    if (!authReady) return
    void refreshProjects()
  }, [authReady, refreshProjects])

  useEffect(() => {
    if (!authReady || !activeProjectId) return
    void refreshProjectData(activeProjectId)
    return () => {
      abortRef.current?.abort()
    }
  }, [authReady, activeProjectId, refreshProjectData])

  const refreshAlerts = useCallback(async (projectId: string) => {
    if (!projectId) return
    try {
      const res = await fetchAlerts(projectId, { refresh: true })
      setAlerts(sortAlerts(res.alerts ?? []))
    } catch (err) {
      console.warn('Manual alerts refresh failed:', err)
    }
  }, [])

  const criticalCount = summarizeAlerts(alerts).critical

  return {
    projects,
    defaultProjectId,
    projectsLoaded,
    tasks,
    unreadableTasks,
    config,
    rawConfig,
    alerts,
    criticalCount,
    loading,
    refreshing,
    error,
    projectUnavailable,
    refreshProjects,
    refreshProjectData,
    refreshAlerts
  }
}
