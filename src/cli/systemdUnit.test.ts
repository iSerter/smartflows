import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { EMBEDDED_SYSTEMD_UNIT_TEMPLATE, renderSystemdUnit } from './systemdUnit'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

describe('systemdUnit generator', () => {
  it('renders resolved node, cli, repo, and PATH with required directives and zero placeholders', () => {
    const unit = renderSystemdUnit({
      nodePath: '/usr/local/bin/node',
      cliPath: '/home/dev/.local/bin/smartflows',
      repoRoot: '/home/dev/projects/my-app',
      pathEnv: '/home/dev/.nvm/versions/node/v22/bin:/usr/bin:/bin'
    })

    expect(unit).toContain(
      'ExecStart=/usr/local/bin/node /home/dev/.local/bin/smartflows --repo /home/dev/projects/my-app serve'
    )
    expect(unit).toContain(
      'Environment=PATH=/home/dev/.nvm/versions/node/v22/bin:/usr/bin:/bin'
    )
    expect(unit).toContain('UMask=0077')
    expect(unit).toContain('Restart=on-failure')
    expect(unit).toContain('KillSignal=SIGTERM')
    expect(unit).toContain('TimeoutStopSec=30')
    expect(unit).toContain('EnvironmentFile=-%h/.smartflows/env')
    expect(unit).toContain('WantedBy=default.target')
    expect(unit).not.toMatch(/@[A-Z_]+@/)
  })

  it('quotes paths containing spaces per systemd rules', () => {
    const unit = renderSystemdUnit({
      nodePath: '/opt/my node/bin/node',
      cliPath: '/home/dev/my cli/bin.js',
      repoRoot: '/home/dev/my repo',
      pathEnv: '/usr/bin:/bin'
    })
    expect(unit).toContain('"/opt/my node/bin/node"')
    expect(unit).toContain('"/home/dev/my cli/bin.js"')
    expect(unit).toContain('"/home/dev/my repo"')
  })

  it('keeps embedded template identical to contrib/systemd/smartflows-serve.service', () => {
    const contribPath = path.resolve(
      __dirname,
      '../../contrib/systemd/smartflows-serve.service'
    )
    const diskTemplate = fs.readFileSync(contribPath, 'utf-8')
    expect(EMBEDDED_SYSTEMD_UNIT_TEMPLATE).toBe(diskTemplate)
  })
})
