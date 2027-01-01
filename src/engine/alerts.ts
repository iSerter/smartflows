import { PRESET_NAMES, type EffectiveSmartFlowsConfig } from '../schemas/config'
import { validateGithubSafety, type GithubSafetyIssue } from '../schemas/githubSafety'
import { alertSeverityRank, type DoctorAlert } from '../schemas/wireTypes'
import type { GhAuthStatus } from '../github/types'
import type {
  BuilderLoginDoctorEntry,
  BuildingConfig,
  SandboxReadinessSection
} from './configLoader'
import type { CodexAuthPermsResult, HeadlessProbeResult } from './headless'

export type BindHostClass = 'loopback' | 'tailscale' | 'wildcard' | 'exposed'

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums: number[] = []
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const n = Number(p)
    if (n < 0 || n > 255) return null
    nums.push(n)
  }
  return nums as [number, number, number, number]
}

/**
 * Classifies `server.host` into loopback, Tailscale (CGNAT 100.64.0.0/10,
 * Tailscale ULA fd7a:115c:a1e0::/48, or MagicDNS *.ts.net), wildcard (0.0.0.0 / ::),
 * or exposed non-loopback address.
 */
export function classifyBindHost(rawHost: string): BindHostClass {
  const host = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === '127.0.0.1' || host === 'localhost' || host === '::1') {
    return 'loopback'
  }
  if (host === '0.0.0.0' || host === '::' || host === '*') {
    return 'wildcard'
  }

  const ipv4 = parseIpv4(host)
  if (ipv4) {
    if (ipv4[0] === 127) return 'loopback'
    // Tailscale CGNAT: 100.64.0.0/10 => 100.64.0.0 .. 100.127.255.255
    if (ipv4[0] === 100 && ipv4[1] >= 64 && ipv4[1] <= 127) {
      return 'tailscale'
    }
    return 'exposed'
  }

  // IPv6 check
  if (host.includes(':')) {
    if (host === '::1' || host === '0:0:0:0:0:0:0:1') return 'loopback'
    if (host.startsWith('fd7a:115c:a1e0:')) return 'tailscale'
    return 'exposed'
  }

  // Hostnames: MagicDNS *.ts.net counts as Tailscale
  if (host.endsWith('.ts.net')) {
    return 'tailscale'
  }

  return 'exposed'
}

export interface AgentAlertInput {
  agentId: string
  provider: string
  callable: boolean
  installed: boolean
  authStatus: string
  subscriptionCompliant: boolean
  loginExpiresAt?: string
  detail: string
  fallbackAgentId?: string
}

export interface WorkflowAlertInput {
  name: string
  brokenReason?: string
  uncallableAgents?: Array<{ agentId: string; reason: string }>
}

function providerHeadlessRemediation(provider: string): string | undefined {
  switch (provider) {
    case 'claude-code':
      return 'claude setup-token'
    case 'codex':
      return 'chmod 600 "${CODEX_HOME:-$HOME/.codex}/auth.json"'
    case 'antigravity':
      return 'agy login --no-browser'
    case 'opencode':
      return 'opencode auth list'
    default:
      return undefined
  }
}

function isLoopbackUrl(urlStr: string | null | undefined): boolean {
  if (!urlStr) return true
  try {
    const parsed = new URL(urlStr)
    return classifyBindHost(parsed.hostname) === 'loopback'
  } catch {
    return false
  }
}

/** Builder agents that the configuration can select directly. */
function configuredBuilderIds(config: EffectiveSmartFlowsConfig): string[] {
  const { builder } = config.implementation
  return [
    ...new Set([builder.agent, ...Object.values(builder.perWave), ...Object.values(builder.perSubtask)])
  ]
}

/** Agents that must be callable. Builders count only when implementation is enabled. */
export function requiredAgentIds(config: EffectiveSmartFlowsConfig): Set<string> {
  return new Set([
    ...config.planning.proposals.agents,
    config.planning.synthesis.agent,
    ...(config.planning.clarify.enabled ? [config.planning.clarify.agent] : []),
    ...(config.implementation.enabled ? configuredBuilderIds(config) : [])
  ])
}

/** The login that the config binds the agent to. Undefined for agents it does not define. */
function loginForAgent(
  agentId: string,
  config: EffectiveSmartFlowsConfig,
  logins: BuilderLoginDoctorEntry[]
): BuilderLoginDoctorEntry | undefined {
  // Fallback chains are not validated, so they may name agents that do not exist.
  if (!Object.hasOwn(config.agents, agentId)) return undefined
  const { provider, model } = config.agents[agentId]!
  return logins.find(
    (l) =>
      l.agentIds.includes(agentId) &&
      l.provider === provider &&
      (provider !== 'opencode' || l.model === model)
  )
}

/** One alert per builder and login. The worst severity of all building configs wins. */
function collectBuilderLoginAlerts(
  configs: EffectiveSmartFlowsConfig[],
  logins: BuilderLoginDoctorEntry[]
): DoctorAlert[] {
  /** Every provider, and OpenCode model, that each builder is bound to. */
  const bindings = new Map<string, Set<string>>()
  const failing = new Map<
    string,
    { agentId: string; login: BuilderLoginDoctorEntry; fallback: string | undefined }
  >()
  for (const config of configs) {
    for (const agentId of configuredBuilderIds(config)) {
      if (!Object.hasOwn(config.agents, agentId)) continue
      const { provider, model } = config.agents[agentId]!
      const binding = provider === 'opencode' ? `${provider}-${model}` : provider
      bindings.set(agentId, (bindings.get(agentId) ?? new Set()).add(binding))

      const login = loginForAgent(agentId, config, logins)
      if (!login || login.available) continue
      const chain = Object.hasOwn(config.fallbacks, agentId)
        ? config.fallbacks[agentId]!
        : Object.keys(config.agents)
      const fallback = chain.find((id) => loginForAgent(id, config, logins)?.available)
      const key = JSON.stringify([agentId, binding])
      const known = failing.get(key)
      if (!known || (known.fallback && !fallback)) failing.set(key, { agentId, login, fallback })
    }
  }

  return [...failing.values()].map(({ agentId, login, fallback }): DoctorAlert => {
    const { provider, model } = login
    const suffix =
      bindings.get(agentId)!.size > 1 ? `-${provider}${model ? `-${model}` : ''}` : ''
    return {
      id: `sandbox-builder-login-${agentId}${suffix}`,
      severity: fallback ? 'warning' : 'critical',
      source: 'agent',
      title: `Builder '${agentId}' (${provider}${model ? `, ${model}` : ''}) has no login for the sandbox`,
      detail: `${login.detail ?? 'The login is unavailable.'}${fallback ? ` Builds fall back to '${fallback}'.` : ''}`,
      ...(login.remediation ? { remediation: login.remediation } : {})
    }
  })
}

function collectSandboxAlerts(
  configs: EffectiveSmartFlowsConfig[],
  sandbox: SandboxReadinessSection
): DoctorAlert[] {
  const alerts: DoctorAlert[] = []
  const tried = sandbox.backends.filter((b) => sandbox.tried.includes(b.driverId))

  // A skipped candidate may well work, so nothing can be said without it.
  if (!sandbox.selected && !tried.some((b) => b.status === 'skipped')) {
    const noImage = tried.find((b) => b.image === 'missing')
    const remediation = noImage?.remediation ?? sandbox.remediation
    alerts.push({
      id: noImage ? 'sandbox-image-missing' : 'sandbox-no-backend',
      severity: 'critical',
      source: 'server',
      title: noImage
        ? `The ${noImage.driverId} sandbox image is missing`
        : sandbox.configuredBackend === 'local'
          ? 'Builds on this machine are not possible'
          : 'No sandbox backend is ready for implementation',
      detail: noImage?.detail ?? sandbox.detail ?? 'No backend is available.',
      ...(remediation ? { remediation } : {})
    })
  }

  if (!sandbox.git.ok) {
    alerts.push({
      id: 'sandbox-git-version',
      severity: 'critical',
      source: 'server',
      title: `Implementation needs git ${sandbox.git.minimum} or later`,
      detail: sandbox.git.version
        ? `Git ${sandbox.git.version} is installed.`
        : 'The git version could not be read.',
      remediation: `Install git ${sandbox.git.minimum} or later.`
    })
  }

  alerts.push(...collectBuilderLoginAlerts(configs, sandbox.logins))

  const remediation = 'Sign in to CLIs of two different families, such as Claude Code and Codex.'
  if (sandbox.agentProblem) {
    alerts.push({
      id: 'local-build-agents',
      severity: 'critical',
      source: 'agent',
      title: 'No agent can build or review on this machine',
      detail: sandbox.agentProblem,
      remediation
    })
  }
  for (const { workflow, detail } of sandbox.workflowAgentProblems ?? []) {
    alerts.push({
      id: `local-build-agents-${workflow}`,
      severity: 'warning',
      source: 'agent',
      title: `No agent can build or review for workflow '${workflow}' on this machine`,
      detail,
      remediation
    })
  }
  return alerts
}

/**
 * Pure alert evaluator shared by `runDoctor` and `GET /api/alerts`.
 * Takes zero I/O and returns deterministic `DoctorAlert[]` sorted by severity then ID.
 */
export function collectAuthAlerts(params: {
  config: EffectiveSmartFlowsConfig
  agents: AgentAlertInput[]
  ghAuth?: GhAuthStatus | null
  ghInstalled: boolean
  headless: HeadlessProbeResult
  hostname: string
  now?: number
  serverHost?: string
  missingBinaries?: string[]
  codexAuthPerms?: CodexAuthPermsResult
  githubRawEnabled?: boolean
  githubSafetyIssues?: GithubSafetyIssue[]
  validWorkflowNames?: readonly string[]
  /** Ignored unless implementation is enabled in the default or a named workflow. */
  sandbox?: SandboxReadinessSection
  /** Configs (default or named workflows) that enable implementation. Defaults to `[config]` when `config.implementation.enabled`. */
  buildingConfigs?: BuildingConfig[]
  /** Named workflows that are broken or have unavailable agents. */
  workflowWarnings?: WorkflowAlertInput[]
  /** Deprecated names found in smartflows.json. */
  legacySandboxNames?: string[]
}): DoctorAlert[] {
  const alerts: DoctorAlert[] = []
  const now = params.now ?? Date.now()
  const { config } = params

  const requiredRoleIds = requiredAgentIds(config)

  // 1. Agent auth, subscription compliance, and expiry rules
  for (const agent of params.agents) {
    const isRequired = requiredRoleIds.has(agent.agentId)
    const remediation = providerHeadlessRemediation(agent.provider)

    if (isRequired && (!agent.callable || !agent.subscriptionCompliant)) {
      alerts.push({
        id: `agent-auth-${agent.agentId}`,
        severity: 'critical',
        source: 'agent',
        title: `Required agent '${agent.agentId}' (${agent.provider}) is not ready`,
        detail: agent.detail,
        ...(remediation ? { remediation } : {})
      })
    }

    if (agent.loginExpiresAt) {
      const expMs = Date.parse(agent.loginExpiresAt)
      if (Number.isFinite(expMs)) {
        const remainingMs = expMs - now
        if (remainingMs < 24 * 3600 * 1000) {
          alerts.push({
            id: `agent-expiry-critical-${agent.agentId}`,
            severity: 'critical',
            source: 'agent',
            title:
              remainingMs <= 0
                ? `Agent '${agent.agentId}' (${agent.provider}) login has expired`
                : `Agent '${agent.agentId}' (${agent.provider}) login expires within 24 hours`,
            detail: `Subscription login timestamp: ${agent.loginExpiresAt}.`,
            expiresAt: agent.loginExpiresAt,
            ...(remediation ? { remediation } : {})
          })
        } else if (remainingMs < 7 * 24 * 3600 * 1000) {
          alerts.push({
            id: `agent-expiry-warning-${agent.agentId}`,
            severity: 'warning',
            source: 'agent',
            title: `Agent '${agent.agentId}' (${agent.provider}) login expires within 7 days`,
            detail: `Subscription login expires at ${agent.loginExpiresAt}. Refresh before unattended runs.`,
            expiresAt: agent.loginExpiresAt,
            ...(remediation ? { remediation } : {})
          })
        }
      }
    }
  }

  if (params.codexAuthPerms?.exists && params.codexAuthPerms.insecure) {
    alerts.push({
      id: 'codex-auth-perms',
      severity: 'warning',
      source: 'agent',
      title: 'Codex auth.json permissions are too permissive',
      detail: 'Codex credentials file is group- or world-readable.',
      remediation: 'chmod 600 "${CODEX_HOME:-$HOME/.codex}/auth.json"'
    })
  }

  // 2. GitHub config & CLI rules
  const safety =
    params.githubSafetyIssues && params.githubSafetyIssues.length > 0
      ? { ok: false as const, issues: params.githubSafetyIssues }
      : validateGithubSafety(config.github, params.validWorkflowNames ?? PRESET_NAMES)
  const rawEnabled = params.githubRawEnabled ?? config.github.enabled
  const effectivelyEnabled = rawEnabled && safety.ok

  if (rawEnabled && !safety.ok) {
    alerts.push({
      id: 'github-unsafe-config',
      severity: 'critical',
      source: 'github',
      title: 'GitHub automation disabled due to unsafe configuration',
      detail: safety.issues.map((i) => `${i.path}: ${i.message}`).join('; '),
      remediation: 'Fix the github.* fields in Settings → GitHub or smartflows.json.'
    })
  }

  if (effectivelyEnabled) {
    if (!params.ghInstalled || !params.ghAuth?.installed || !params.ghAuth?.ok) {
      alerts.push({
        id: 'github-gh-auth',
        severity: 'critical',
        source: 'github',
        title: !params.ghInstalled
          ? 'GitHub CLI (gh) is not installed'
          : 'GitHub CLI (gh) is not authenticated',
        detail:
          params.ghAuth?.detail ||
          'GitHub automation is enabled, but `gh` cannot authenticate to github.com.',
        remediation: 'gh auth login'
      })
    }

    if (config.github.pollerHosts.length === 0) {
      alerts.push({
        id: 'github-poller-hosts-empty',
        severity: 'warning',
        source: 'github',
        title: 'github.pollerHosts is empty',
        detail:
          'Any machine running smartflows serve for this repository will poll GitHub. Set pollerHosts if multiple hosts run serve.',
        remediation: `Add "${params.hostname}" to github.pollerHosts in smartflows.json.`
      })
    }

    if (config.github.allowedActors.length > 1) {
      alerts.push({
        id: 'github-multiple-actors',
        severity: 'warning',
        source: 'github',
        title: 'Multiple users listed in github.allowedActors',
        detail:
          'SmartFlows uses personal vendor subscriptions. List only the subscription owner to stay compliant with vendor ToS.'
      })
    }

    if (params.headless.isHeadless && isLoopbackUrl(config.github.workbenchBaseUrl)) {
      alerts.push({
        id: 'github-loopback-workbench-url',
        severity: 'info',
        source: 'server',
        title: 'Workbench link base URL is loopback on a headless host',
        detail:
          'GitHub issue comments will link to a loopback address that remote devices cannot open.',
        remediation:
          'Set github.workbenchBaseUrl to your https://<host>.<tailnet>.ts.net Tailscale Serve URL.'
      })
    }
  }

  // 3. Server bind host & systemd PATH rules
  const bindHost = params.serverHost ?? config.server.host
  const bindClass = classifyBindHost(bindHost)
  if (bindClass === 'wildcard' || bindClass === 'exposed') {
    alerts.push({
      id: 'server-unsafe-bind',
      severity: 'critical',
      source: 'server',
      title: `Server bind host '${bindHost}' exposes SmartFlows outside loopback/Tailscale`,
      detail:
        'SmartFlows must only bind to loopback (127.0.0.1 / ::1) or a Tailscale address (100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net).',
      remediation: 'Set server.host to 127.0.0.1 and expose via `tailscale serve --bg --https=443 http://127.0.0.1:4317`.'
    })
  }

  if (params.headless.underSystemd) {
    const missing = params.missingBinaries ?? params.agents
      .filter((a) => requiredRoleIds.has(a.agentId) && !a.installed)
      .map((a) => a.provider)
    if (missing.length > 0) {
      const uniq = [...new Set(missing)]
      alerts.push({
        id: 'systemd-missing-path-binaries',
        severity: 'critical',
        source: 'server',
        title: 'Required agent binaries missing from systemd PATH',
        detail: `Running under systemd, but required binaries were not found on PATH: ${uniq.join(', ')}.`,
        remediation: 'Regenerate unit with `smartflows serve --print-systemd-unit` so Environment=PATH includes your CLI directories.'
      })
    }
  }

  if (params.legacySandboxNames?.length) {
    alerts.push({
      id: 'sandbox-legacy-names',
      severity: 'info',
      source: 'server',
      title: 'smartflows.json uses old sandbox names',
      detail: `${params.legacySandboxNames.join(' and ')}: \`unsafe-local\` is now called \`local\`, and \`allowUnsafeLocal\` has no effect any more.`,
      remediation: 'Saving the settings once removes them.'
    })
  }

  // 4. Named workflow warnings
  for (const wf of params.workflowWarnings ?? []) {
    if (wf.brokenReason) {
      alerts.push({
        id: `workflow-broken-${wf.name}`,
        severity: 'warning',
        source: 'server',
        title: `Workflow '${wf.name}' is broken`,
        detail: wf.brokenReason,
        remediation: 'Fix or remove the workflow in Settings → Workflows or smartflows.json.'
      })
    } else if (wf.uncallableAgents && wf.uncallableAgents.length > 0) {
      alerts.push({
        id: `workflow-agents-${wf.name}`,
        severity: 'warning',
        source: 'agent',
        title: `Workflow '${wf.name}' has unavailable agents: ${wf.uncallableAgents.map((a) => a.agentId).join(', ')}`,
        detail: wf.uncallableAgents.map((a) => `${a.agentId}: ${a.reason}`).join('; '),
        remediation: 'Sign in to the missing provider CLI or update the workflow agents.'
      })
    }
  }

  // 5. Implementation sandbox rules
  const effectiveBuildingConfigs =
    params.buildingConfigs ?? (config.implementation.enabled ? [{ workflow: null, config }] : [])
  if (effectiveBuildingConfigs.length > 0 && params.sandbox) {
    const configs = effectiveBuildingConfigs.map((b) => b.config)
    alerts.push(...collectSandboxAlerts(configs, params.sandbox))
  }

  return alerts.sort((a, b) => {
    const diff = alertSeverityRank(a.severity) - alertSeverityRank(b.severity)
    return diff !== 0 ? diff : a.id.localeCompare(b.id)
  })
}
