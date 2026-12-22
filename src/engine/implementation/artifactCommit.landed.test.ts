import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { hasLandedCode } from './artifactCommit'
import {
  installLandingFixture,
  passingGates,
  put,
  startRun,
  taskDir
} from './testing/landingFixture'

installLandingFixture()

describe('hasLandedCode', () => {
  it('turns true with the first landing, even when its record is lost or broken', async () => {
    const run = await startRun()
    const check = () => hasLandedCode({ git: run.git, taskDir, ref: run.target.ref })
    const req = await run.build('T01', { 'src/b.ts': 'b\n' })
    expect(await check()).toBe(false)

    const crash = (step: string) => {
      if (step === 'branch-updated') throw new Error('crash')
    }
    await expect(run.lander(crash).land(req(passingGates()))).rejects.toThrow('crash')
    expect(await check()).toBe(true)

    const res = await run.lander().land(req(passingGates()))
    if (!res.ok) throw new Error(res.message)
    expect(await check()).toBe(true)
    put(`data/04-implementation/${res.recordPath}`, '{', taskDir)
    expect(await check()).toBe(true)
  })

  it('is false for a task that was never built', async () => {
    const run = await startRun()
    fs.rmSync(path.join(taskDir, 'data/04-implementation'), { recursive: true })
    expect(await hasLandedCode({ git: run.git, taskDir, ref: run.target.ref })).toBe(false)
  })
})
