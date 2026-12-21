import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkCodexAuthFilePerms, probeHeadless } from './headless'

describe('headless probes', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-headless-'))
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('detects headless Linux, systemd, D-Bus, and linger status from env and loginctl', async () => {
    const linuxHeadless = await probeHeadless({
      platform: 'linux',
      env: { USER: 'dev', INVOCATION_ID: 'unit-123' },
      execFileImpl: async () => ({ exitCode: 0, stdout: 'Linger=yes\n' })
    })
    expect(linuxHeadless).toEqual({
      platform: 'linux',
      isHeadless: true,
      hasDbusSession: false,
      underSystemd: true,
      lingerEnabled: true
    })

    const linuxDesktop = await probeHeadless({
      platform: 'linux',
      env: { USER: 'dev', DISPLAY: ':0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' },
      execFileImpl: async () => ({ exitCode: 0, stdout: 'Linger=no\n' })
    })
    expect(linuxDesktop.isHeadless).toBe(false)
    expect(linuxDesktop.hasDbusSession).toBe(true)
    expect(linuxDesktop.underSystemd).toBe(false)
    expect(linuxDesktop.lingerEnabled).toBe(false)

    const mac = await probeHeadless({
      platform: 'darwin',
      env: {}
    })
    expect(mac.isHeadless).toBe(false)
    expect(mac.lingerEnabled).toBeUndefined()
  })

  it('flags group- or world-readable CODEX_HOME/auth.json and accepts 0600', () => {
    const authFile = path.join(tmpDir, 'auth.json')
    fs.writeFileSync(authFile, '{}', { mode: 0o644 })
    fs.chmodSync(authFile, 0o644)

    const insecure = checkCodexAuthFilePerms({ CODEX_HOME: tmpDir })
    expect(insecure.exists).toBe(true)
    expect(insecure.insecure).toBe(true)

    fs.chmodSync(authFile, 0o600)
    const secure = checkCodexAuthFilePerms({ CODEX_HOME: tmpDir })
    expect(secure.exists).toBe(true)
    expect(secure.insecure).toBe(false)
  })
})
