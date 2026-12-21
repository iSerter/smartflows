export interface ProjectEntry {
  id: string
  name: string
  path: string
  addedAt: string
}

export interface TaskSummaryItem {
  slug: string
  manifest: any
  state: any
}

export interface FullTaskDetail {
  projectId: string
  config: any
  manifest: any
  state: any
  documents: {
    briefMarkdown: string
    masterPlanMarkdown: string | null
    decisionSummaryMarkdown: string | null
    ledgerMarkdown: string | null
    conflictCandidateMarkdown: string | null
    suggestions: Array<any & { markdown: string }>
    suggestionReviews: Array<any & { markdown: string; data: any }>
    masterReviews: Array<any & { markdown: string; data: any }>
    masterHistory: Array<any & { markdown: string }>
    splitTasks: Array<{ path: string; markdown: string }>
  }
  records: {
    ledger: any | null
    decisions: any | null
    notes: any | null
    clarifications: any | null
    context: any | null
    taskGraph: any | null
  }
}

async function apiFetch<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {})
    }
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.ok === false) {
    const err = new Error(data?.error ?? `HTTP ${res.status}`) as Error & { status?: number }
    err.status = res.status
    throw err
  }
  return data as T
}

/**
 * Exchanges `#token=...` from the URL hash fragment for an `HttpOnly; SameSite=Strict`
 * session cookie and immediately scrubs the hash from browser history.
 */
export async function bootstrapSessionFromUrlHash(): Promise<boolean> {
  const hash = window.location.hash
  if (hash && hash.includes('token=')) {
    const params = new URLSearchParams(hash.replace(/^#/, ''))
    const token = params.get('token')
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    if (token) {
      await loginWithToken(token)
      return true
    }
  }
  const status = await getSessionStatus().catch(() => ({ authenticated: false }))
  return Boolean(status.authenticated)
}

export async function loginWithToken(token: string): Promise<void> {
  await apiFetch('/api/session', {
    method: 'POST',
    body: JSON.stringify({ token })
  })
}

export async function getSessionStatus(): Promise<{ authenticated: boolean; defaultProjectId?: string }> {
  return apiFetch('/api/session/status')
}

export async function fetchProjects(): Promise<{ defaultProjectId: string; projects: ProjectEntry[] }> {
  return apiFetch('/api/projects')
}

export async function registerProject(repoPath: string, name?: string): Promise<{ project: ProjectEntry }> {
  return apiFetch('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ path: repoPath, name })
  })
}

export async function fetchTasks(projectId?: string): Promise<{ tasks: TaskSummaryItem[] }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/tasks${qs}`)
}

export async function createTaskApi(params: {
  projectId?: string
  slug: string
  preset?: string
  briefContent?: string
}): Promise<{ slug: string; state: any }> {
  return apiFetch('/api/tasks', {
    method: 'POST',
    body: JSON.stringify(params)
  })
}

export async function fetchTaskDetail(slug: string, projectId?: string): Promise<FullTaskDetail> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/tasks/${encodeURIComponent(slug)}${qs}`)
}

export async function saveTaskBrief(slug: string, content: string, projectId?: string): Promise<void> {
  await apiFetch(`/api/tasks/${encodeURIComponent(slug)}/brief`, {
    method: 'PUT',
    body: JSON.stringify({ projectId, content })
  })
}

export async function saveTaskMasterPlan(params: {
  slug: string
  content: string
  expectedSha256?: string
  projectId?: string
}): Promise<{ sha256: string; revision: number }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/master-plan`, {
    method: 'PUT',
    body: JSON.stringify(params)
  })
}

export async function submitClarificationsApi(params: {
  slug: string
  answers: Record<string, string>
  continuePlan?: boolean
  projectId?: string
}): Promise<void> {
  await apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/clarify`, {
    method: 'POST',
    body: JSON.stringify(params)
  })
}

export async function previewBatchApi(params: {
  slug: string
  projectId?: string
  action: 'plan' | 'suggest' | 'review' | 'master' | 'split'
  agents?: string[]
  reviewsPerPlan?: number | 'all-peers'
  autoReview?: boolean
}): Promise<{ preview: any }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/preview`, {
    method: 'POST',
    body: JSON.stringify(params)
  })
}

export async function triggerTaskAction(params: {
  slug: string
  action: string
  payload?: Record<string, unknown>
  projectId?: string
}): Promise<any> {
  return apiFetch(
    `/api/tasks/${encodeURIComponent(params.slug)}/actions/${encodeURIComponent(params.action)}`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(params.payload ?? {}),
        projectId: params.projectId
      })
    }
  )
}

export async function fetchLiveRuns(projectId?: string): Promise<{ runs: any[] }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/runs${qs}`)
}

export async function cancelLiveRun(agentRunId: string): Promise<void> {
  await apiFetch(`/api/runs/${encodeURIComponent(agentRunId)}/cancel`, {
    method: 'POST'
  })
}

export async function fetchDoctor(projectId?: string): Promise<{ report: any }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/doctor${qs}`)
}

export async function fetchConfig(projectId?: string): Promise<{
  configPath: string
  existsOnDisk: boolean
  raw: any
  effective: any
}> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/config${qs}`)
}

export async function saveConfigApi(config: unknown, projectId?: string): Promise<{
  raw: any
  effective: any
}> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/config${qs}`, {
    method: 'PUT',
    body: JSON.stringify({ config })
  })
}

export async function fetchPresets(): Promise<{ presets: Record<string, any> }> {
  return apiFetch('/api/presets')
}
