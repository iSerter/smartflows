import { useCallback, useEffect, useRef, useState } from 'react'
import {
  fetchConfig,
  fetchProjects,
  fetchTasks,
  type ProjectEntry,
  type TaskSummaryItem
} from '../api'

export interface ProjectDataState {
  projects: ProjectEntry[]
  defaultProjectId: string
  projectsLoaded: boolean
  tasks: TaskSummaryItem[]
  config: any | null
  rawConfig: any | null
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
  const [config, setConfig] = useState<any | null>(null)
  const [rawConfig, setRawConfig] = useState<any | null>(null)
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
        const [tasksRes, cfgRes] = await Promise.all([
          fetchTasks(projectId, ac.signal),
          fetchConfig(projectId, ac.signal)
        ])
        if (ac.signal.aborted || seq !== seqRef.current) return
        committedProjectRef.current = projectId
        setTasks(tasksRes.tasks)
        setConfig(cfgRes.effective)
        setRawConfig(cfgRes.raw)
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

  return {
    projects,
    defaultProjectId,
    projectsLoaded,
    tasks,
    config,
    rawConfig,
    loading,
    refreshing,
    error,
    projectUnavailable,
    refreshProjects,
    refreshProjectData
  }
}
