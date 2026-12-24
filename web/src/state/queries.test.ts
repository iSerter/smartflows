import { QueryObserver, type QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createQueryClient, isBusyQuery, queryKeys, recheckAlerts, alertsQuery, taskQuery, tasksQuery } from './queries'

let client: QueryClient
/** Requests that wait for an answer, by URL. */
let requests: Map<string, { answer: (body: object, status?: number) => void; signal: AbortSignal }>

beforeEach(() => {
  client = createQueryClient()
  requests = new Map()
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    new Promise<Response>((resolve) => {
      requests.set(url, {
        answer: (body, status = 200) => resolve(new Response(JSON.stringify(body), { status })),
        signal: init.signal!
      })
    })
  )
})
afterEach(() => {
  client.clear()
  vi.unstubAllGlobals()
})

const urlOf = (slug: string) => `/api/tasks/${slug}?projectId=p1`

it('never shows one task under the key of another, whatever answers first', async () => {
  const view = new QueryObserver(client, taskQuery('p1', 'a'))
  const stop = view.subscribe(() => {})
  await vi.waitFor(() => expect(requests.has(urlOf('a'))).toBe(true))

  view.setOptions(taskQuery('p1', 'b'))
  expect(requests.get(urlOf('a'))!.signal.aborted).toBe(true)
  await vi.waitFor(() => expect(requests.has(urlOf('b'))).toBe(true))
  requests.get(urlOf('b'))!.answer({ projectId: 'p1', manifest: { slug: 'b' } })
  await vi.waitFor(() => expect(view.getCurrentResult().data?.manifest.slug).toBe('b'))

  // The abandoned request answers anyway.
  requests.get(urlOf('a'))!.answer({ projectId: 'p1', manifest: { slug: 'a' } })
  await new Promise((r) => setTimeout(r, 5))
  expect(view.getCurrentResult().data?.manifest.slug).toBe('b')
  expect(client.getQueryData(queryKeys.task('p1', 'a'))).toBeUndefined()

  view.setOptions(taskQuery('p1', 'c'))
  expect(view.getCurrentResult().data).toBeUndefined()
  stop()
  expect(client.isFetching({ predicate: isBusyQuery })).toBe(0)
})

it('refuses an answer about another repository', async () => {
  const result = client.fetchQuery(tasksQuery('p1'))
  await vi.waitFor(() => expect(requests.size).toBe(1))
  requests.get('/api/tasks?projectId=p1')!.answer({ projectId: 'p2', tasks: [], unreadable: [] })
  await expect(result).rejects.toThrow('another repository')
})

it('fails at once, with the status and code of the server', async () => {
  const result = client.fetchQuery(taskQuery('p1', 'a'))
  await vi.waitFor(() => expect(requests.size).toBe(1))
  requests.get(urlOf('a'))!.answer({ ok: false, error: 'Gone', code: 'TASK_NOT_FOUND' }, 404)
  await expect(result).rejects.toMatchObject({ message: 'Gone', status: 404, code: 'TASK_NOT_FOUND' })
})

it('skips the cache of the server only for the health check the user asked for', async () => {
  const stop = new QueryObserver(client, alertsQuery('p1')).subscribe(() => {})
  const plain = '/api/alerts?projectId=p1'
  await vi.waitFor(() => expect(requests.has(plain)).toBe(true))
  requests.get(plain)!.answer({ alerts: [] })
  await vi.waitFor(() => expect(client.getQueryData(queryKeys.alerts('p1'))).toBeTruthy())

  void recheckAlerts(client, 'p1')
  await vi.waitFor(() => expect(requests.has(`${plain}&refresh=1`)).toBe(true))
  requests.clear()
  void client.refetchQueries({ queryKey: queryKeys.alerts('p1') })
  await vi.waitFor(() => expect([...requests.keys()]).toEqual([plain]))
  stop()
})
