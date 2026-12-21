import { execFile as nodeExecFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface HeadlessProbeResult {
  platform: NodeJS.Platform
  isHeadless: boolean
  hasDbusSession: boolean
  underSystemd: boolean
  lingerEnabled?: boolean
}

export type HeadlessExecFile = (
  file: string,
  args: string[],
  opts: { timeout?: number }
) => Promise<{ stdout: string; exitCode: number }>

function defaultExec(
  file: string,
  args: string[],
  opts: { timeout?: number }
): Promise<{ stdout: string; exitCode: number }> {
  return new Promise((resolve) => {
    nodeExecFile(
      file,
      args,
      { timeout: opts.timeout ?? 2500, encoding: 'utf-8' },
      (err, stdout) => {
        if (err) {
          const code = typeof (err as any).code === 'number' ? (err as any).code : 1
          resolve({ stdout: String(stdout ?? ''), exitCode: code })
          return
        }
        resolve({ stdout: String(stdout ?? ''), exitCode: 0 })
      }
    )
  })
}

export async function probeHeadless(opts?: {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  execFileImpl?: HeadlessExecFile
}): Promise<HeadlessProbeResult> {
  const env = opts?.env ?? process.env
  const platform = opts?.platform ?? process.platform
  const isHeadless = platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY
  const hasDbusSession = Boolean(env.DBUS_SESSION_BUS_ADDRESS)
  const underSystemd = Boolean(env.INVOCATION_ID)

  let lingerEnabled: boolean | undefined
  if (platform === 'linux') {
    const user = env.USER || env.LOGNAME
    if (user) {
      try {
        const execImpl = opts?.execFileImpl ?? defaultExec
        const res = await execImpl('loginctl', ['show-user', user, '--property=Linger'], {
          timeout: 2500
        })
        if (res.exitCode === 0) {
          const trimmed = res.stdout.trim()
          if (/^Linger=yes$/im.test(trimmed)) lingerEnabled = true
          else if (/^Linger=no$/im.test(trimmed)) lingerEnabled = false
        }
      } catch {
        lingerEnabled = undefined
      }
    }
  }

  return {
    platform,
    isHeadless,
    hasDbusSession,
    underSystemd,
    ...(lingerEnabled !== undefined ? { lingerEnabled } : {})
  }
}

export interface CodexAuthPermsResult {
  exists: boolean
  path: string
  mode?: number
  insecure: boolean
}

/**
 * Checks whether `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) is group- or world-readable.
 */
export function checkCodexAuthFilePerms(
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir()
): CodexAuthPermsResult {
  const codexHome = env.CODEX_HOME?.trim() || path.join(homeDir, '.codex')
  const authPath = path.join(codexHome, 'auth.json')
  if (!fs.existsSync(authPath)) {
    return { exists: false, path: authPath, insecure: false }
  }
  try {
    const mode = fs.statSync(authPath).mode & 0o777
    const insecure = (mode & 0o077) !== 0
    return { exists: true, path: authPath, mode, insecure }
  } catch {
    return { exists: true, path: authPath, insecure: false }
  }
}
