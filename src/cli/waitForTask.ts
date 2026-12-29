import type { SmartFlowsEngine } from '../engine/workflows'
import { describeImplementation } from './implementCommands'

/** One idle poll can fall into the gap between two steps of `run`. */
const IDLE_POLLS = 2

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** `smartflows wait`: returns once the task has no run in flight. */
export async function waitForTask(params: {
  engine: Pick<SmartFlowsEngine, 'getTaskStatus'>
  repoRoot: string
  slug: string
  untilPause: boolean
  json: boolean
  timeoutMs: number
  out(line: string): void
  setExitCode(code: number): void
  pollMs?: number
  graceMs?: number
}): Promise<void> {
  const { engine, repoRoot, slug, out } = params
  const deadline = Date.now() + params.timeoutMs

  // Brief initial grace window so a freshly `--detach`ed worker registers `inFlight[]`
  await sleep(params.graceMs ?? 400)

  let idlePolls = 0
  for (;;) {
    const { state, taskDir } = await engine.getTaskStatus(slug)
    if (state.inFlightRuns.length > 0) {
      idlePolls = 0
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for task '${slug}' in-flight runs to finish.`)
      }
    } else if (++idlePolls >= IDLE_POLLS) {
      if (params.json) {
        out(JSON.stringify(state, null, 2))
      } else {
        out(`Task '${slug}' settled at [${state.badge}].`)
        if (state.badge === 'IMPLEMENTATION_PAUSED' || state.badge === 'PLAN_INVALIDATED') {
          const ref = { repoRoot, slug: state.slug, taskDir }
          for (const line of describeImplementation(ref, state, 'pause')) out(line)
        }
      }
      if (
        params.untilPause &&
        state.badge !== 'APPROVED' &&
        state.badge !== 'SPLIT_COMPLETE' &&
        state.badge !== 'READY_TO_MERGE' &&
        state.badge !== 'COMPLETED' &&
        state.badge !== 'CANCELLED'
      ) {
        params.setExitCode(42)
      }
      return
    }
    await sleep(params.pollMs ?? 1000)
  }
}
