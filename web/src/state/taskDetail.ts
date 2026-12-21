import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchTaskDetail, type ApiError, type FullTaskDetail } from '../api'

export interface TaskDetailSnapshot {
  detail: FullTaskDetail | null
  loading: boolean
  refreshing: boolean
  error: string | null
  notFound: boolean
}

export type FetchTaskDetailFn = (
  slug: string,
  projectId: string,
  signal: AbortSignal
) => Promise<FullTaskDetail>

/**
 * Pure controller encapsulating AbortController + monotonic sequence guards
 * so out-of-order responses can NEVER overwrite a newer `(projectId, slug)` view.
 */
export class TaskDetailController {
  private seq = 0
  private activeController: AbortController | null = null
  private currentKey = ''
  private state: TaskDetailSnapshot = {
    detail: null,
    loading: false,
    refreshing: false,
    error: null,
    notFound: false
  }
  private readonly onChange: (next: TaskDetailSnapshot) => void
  private readonly fetcher: FetchTaskDetailFn

  constructor(onChange: (next: TaskDetailSnapshot) => void, fetcher: FetchTaskDetailFn = fetchTaskDetail) {
    this.onChange = onChange
    this.fetcher = fetcher
  }

  private emit(patch: Partial<TaskDetailSnapshot>): void {
    this.state = { ...this.state, ...patch }
    this.onChange(this.state)
  }

  getState(): TaskDetailSnapshot {
    return this.state
  }

  abort(): void {
    this.activeController?.abort()
    this.activeController = null
  }

  async load(projectId: string, slug: string): Promise<void> {
    this.activeController?.abort()
    const key = `${projectId}::${slug}`
    const isSameTask =
      this.currentKey === key &&
      this.state.detail !== null &&
      this.state.detail.projectId === projectId &&
      this.state.detail.manifest?.slug === slug

    this.currentKey = key
    const ac = new AbortController()
    this.activeController = ac
    const mySeq = ++this.seq

    if (isSameTask) {
      this.emit({ refreshing: true, notFound: false })
    } else {
      // Stale-while-revalidate: keep last-good detail behind a progress hairline until new one commits
      this.emit({ loading: this.state.detail === null, refreshing: true, error: null, notFound: false })
    }

    try {
      const detail = await this.fetcher(slug, projectId, ac.signal)
      if (ac.signal.aborted || mySeq !== this.seq || this.currentKey !== key) {
        return
      }
      this.emit({
        detail,
        loading: false,
        refreshing: false,
        error: null,
        notFound: false
      })
    } catch (err: any) {
      if (ac.signal.aborted || mySeq !== this.seq || this.currentKey !== key) {
        return
      }
      const apiErr = err as ApiError
      const is404 = apiErr?.status === 404
      this.emit({
        loading: false,
        refreshing: false,
        error: apiErr?.message ?? String(err),
        notFound: is404
      })
    }
  }
}

export function useTaskDetail(projectId: string, slug: string | null) {
  const [snap, setSnap] = useState<TaskDetailSnapshot>({
    detail: null,
    loading: Boolean(slug),
    refreshing: false,
    error: null,
    notFound: false
  })

  const controllerRef = useRef<TaskDetailController | null>(null)
  if (!controllerRef.current) {
    controllerRef.current = new TaskDetailController(setSnap)
  }

  const reload = useCallback(async () => {
    if (!projectId || !slug) return
    await controllerRef.current!.load(projectId, slug)
  }, [projectId, slug])

  useEffect(() => {
    if (!projectId || !slug) {
      controllerRef.current?.abort()
      return
    }
    void controllerRef.current!.load(projectId, slug)
    return () => {
      controllerRef.current?.abort()
    }
  }, [projectId, slug])

  return {
    ...snap,
    reload
  }
}
