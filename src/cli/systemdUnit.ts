import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const EMBEDDED_SYSTEMD_UNIT_TEMPLATE = `[Unit]
Description=SmartFlows dev server
After=network-online.target

[Service]
Type=simple
ExecStart=@NODE@ @SMARTFLOWS_CLI@ --repo @REPO@ serve
Environment=PATH=@PATH@
EnvironmentFile=-%h/.smartflows/env
UMask=0077
Restart=on-failure
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=30

[Install]
WantedBy=default.target
`

function quoteSystemdArg(value: string): string {
  if (/[\s"'\\]/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }
  return value
}

function loadUnitTemplate(): string {
  try {
    const dir = path.dirname(fileURLToPath(import.meta.url))
    const candidates = [
      path.resolve(dir, '../../contrib/systemd/smartflows-serve.service'),
      path.resolve(dir, '../../../contrib/systemd/smartflows-serve.service')
    ]
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return fs.readFileSync(c, 'utf-8')
      }
    }
  } catch {
    /* fall back to embedded template */
  }
  return EMBEDDED_SYSTEMD_UNIT_TEMPLATE
}

/**
 * Renders a user-level systemd unit for `smartflows serve`.
 * Quotes paths containing spaces per systemd rules and never embeds tokens or secrets.
 */
export function renderSystemdUnit(params: {
  nodePath?: string
  cliPath: string
  repoRoot: string
  pathEnv?: string
}): string {
  const nodePath = quoteSystemdArg(params.nodePath ?? process.execPath)
  const cliPath = quoteSystemdArg(params.cliPath)
  const repoRoot = quoteSystemdArg(path.resolve(params.repoRoot))
  const pathEnv = quoteSystemdArg(params.pathEnv ?? process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin')

  const template = loadUnitTemplate()
  return template
    .replace('@NODE@', nodePath)
    .replace('@SMARTFLOWS_CLI@', cliPath)
    .replace('@REPO@', repoRoot)
    .replace('@PATH@', pathEnv)
}
