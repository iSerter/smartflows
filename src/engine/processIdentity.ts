import {
  getProcessStartTime as lookUpStartTime,
  isProcessOwnerAlive as lookUpOwner
} from '@iserter/cli-agents'

let ownStartTime: string | null = null

/**
 * Each lookup runs `ps` and blocks the server, for about 20 ms on macOS. Every status read asks
 * several times for this very process, whose start never changes, so that answer is kept. Other
 * processes are looked up every time, because their ID can be reused.
 */
export function getProcessStartTime(pid: number): string | null {
  if (pid !== process.pid) return lookUpStartTime(pid)
  ownStartTime ??= lookUpStartTime(pid)
  return ownStartTime
}

export function isProcessOwnerAlive(pid: number, expectedStartTime: string): boolean {
  if (pid !== process.pid) return lookUpOwner(pid, expectedStartTime)
  const actual = getProcessStartTime(pid)
  return actual !== null && (!expectedStartTime || actual === expectedStartTime)
}
