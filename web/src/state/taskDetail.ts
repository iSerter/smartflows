import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import type { ApiError, FullTaskDetail } from '../api'
import { errorMessage, taskQuery } from './queries'
import { liveSync } from './sync'

export interface TaskDetail {
  /** Null until the task has loaded once. An error can come with data from before. */
  detail: FullTaskDetail | null
  error: string | null
  /** The server says that the task does not exist. Any other failure may be temporary. */
  notFound: boolean
  refreshing: boolean
  reload: () => Promise<void>
}

export function useTaskDetail(authReady: boolean, pid: string, slug: string | null): TaskDetail {
  const query = useQuery({
    ...taskQuery(pid, slug ?? ''),
    enabled: authReady && pid !== '' && slug !== null
  })
  return {
    detail: query.data ?? null,
    error: errorMessage(query.error),
    notFound: (query.error as ApiError | null)?.code === 'TASK_NOT_FOUND',
    refreshing: query.isFetching,
    reload: useCallback(async () => {
      if (slug !== null) await liveSync.refetchTask(pid, slug)
    }, [pid, slug])
  }
}
