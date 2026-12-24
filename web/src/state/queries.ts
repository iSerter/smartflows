import {
  QueryClient,
  queryOptions,
  useIsFetching,
  type Query,
  type QueryKey
} from '@tanstack/react-query'
import {
  fetchAlerts,
  fetchConfig,
  fetchDoctor,
  fetchGithubStatus,
  fetchImplementation,
  fetchImplementationDiff,
  fetchPresets,
  fetchProjects,
  fetchTaskDetail,
  fetchTasks,
  previewBatchApi
} from '../api'

/** Everything the page shows from the server has its key here. */
export const queryKeys = {
  projects: ['projects'] as const,
  presets: ['presets'] as const,
  project: (pid: string) => ['project', pid] as const,
  tasks: (pid: string) => ['project', pid, 'tasks'] as const,
  config: (pid: string) => ['project', pid, 'config'] as const,
  alerts: (pid: string) => ['project', pid, 'alerts'] as const,
  github: (pid: string) => ['project', pid, 'github'] as const,
  doctor: (pid: string) => ['project', pid, 'doctor'] as const,
  /** Also the prefix of everything else about the task. */
  task: (pid: string, slug: string) => ['project', pid, 'task', slug] as const,
  implementation: (pid: string, slug: string) =>
    ['project', pid, 'task', slug, 'implementation'] as const,
  diff: (pid: string, slug: string, subtaskId: string) =>
    ['project', pid, 'task', slug, 'diff', subtaskId] as const,
  preview: (pid: string, params: PreviewParams) => ['project', pid, 'preview', params] as const
}

export type PreviewParams = Omit<Parameters<typeof previewBatchApi>[0], 'projectId'>

/** Doctor and cost previews are slow, so no event refetches them and no loading bar waits for them. */
export function isSlowKey(key: QueryKey): boolean {
  return key[0] === 'project' && (key[2] === 'doctor' || key[2] === 'preview')
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // The server is local, so the browser's offline state says nothing about it.
        networkMode: 'always',
        // A failure shows at once, with a Retry button.
        retry: false,
        // `sync.ts` does this. The built-in version misses a switch between two visible windows.
        refetchOnWindowFocus: false
      }
    }
  })
}

export const queryClient = createQueryClient()

/** Refuses an answer about another repository, which would otherwise be stored under this key. */
function ofProject<T extends { projectId: string }>(pid: string, answer: T): T {
  if (answer.projectId !== pid) {
    throw new Error('The server answered for another repository.')
  }
  return answer
}

export const projectsQuery = () =>
  queryOptions({
    queryKey: queryKeys.projects,
    queryFn: ({ signal }) => fetchProjects(signal)
  })

export const presetsQuery = () =>
  queryOptions({
    queryKey: queryKeys.presets,
    queryFn: async ({ signal }) => (await fetchPresets(signal)).presets
  })

export const tasksQuery = (pid: string) =>
  queryOptions({
    queryKey: queryKeys.tasks(pid),
    queryFn: async ({ signal }) => ofProject(pid, await fetchTasks(pid, signal))
  })

export const configQuery = (pid: string) =>
  queryOptions({
    queryKey: queryKeys.config(pid),
    queryFn: async ({ signal }) => ofProject(pid, await fetchConfig(pid, signal))
  })

/** Repositories whose next alerts request has to skip the server's cache. */
const freshAlerts = new Set<string>()

export const alertsQuery = (pid: string) =>
  queryOptions({
    queryKey: queryKeys.alerts(pid),
    queryFn: ({ signal }) => fetchAlerts(pid, { refresh: freshAlerts.delete(pid), signal })
  })

/** The user's Refresh button: a new health check instead of the server's last one. */
export async function recheckAlerts(client: QueryClient, pid: string): Promise<void> {
  freshAlerts.add(pid)
  await client.refetchQueries({ queryKey: queryKeys.alerts(pid), exact: true })
}

export const githubQuery = (pid: string) =>
  queryOptions({
    queryKey: queryKeys.github(pid),
    queryFn: async ({ signal }) => ofProject(pid, await fetchGithubStatus(pid, signal))
  })

export const doctorQuery = (pid: string) =>
  queryOptions({
    queryKey: queryKeys.doctor(pid),
    queryFn: async ({ signal }) => (await fetchDoctor(pid, signal)).report
  })

export const taskQuery = (pid: string, slug: string) =>
  queryOptions({
    queryKey: queryKeys.task(pid, slug),
    queryFn: async ({ signal }) => ofProject(pid, await fetchTaskDetail(slug, pid, signal))
  })

export const implementationQuery = (pid: string, slug: string) =>
  queryOptions({
    queryKey: queryKeys.implementation(pid, slug),
    queryFn: ({ signal }) => fetchImplementation(slug, pid, signal)
  })

export const diffQuery = (pid: string, slug: string, subtaskId: string) =>
  queryOptions({
    queryKey: queryKeys.diff(pid, slug, subtaskId),
    queryFn: ({ signal }) => fetchImplementationDiff(slug, subtaskId, pid, signal)
  })

export const previewQuery = (pid: string, params: PreviewParams) =>
  queryOptions({
    queryKey: queryKeys.preview(pid, params),
    queryFn: async ({ signal }) =>
      (await previewBatchApi({ ...params, projectId: pid }, signal)).preview
  })

export function errorMessage(err: unknown): string | null {
  if (err === null || err === undefined) return null
  return err instanceof Error ? err.message : String(err)
}

export const isBusyQuery = (query: Query): boolean => query.isActive() && !isSlowKey(query.queryKey)

/** True while something on screen loads. A request that was given up does not count. */
export function useLoadingBar(): boolean {
  return useIsFetching({ predicate: isBusyQuery }) > 0
}
