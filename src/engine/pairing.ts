import {
  verifyOpenCodeModelSubscription,
  type CliModelFamily,
  type CliProviderId,
  type DetectionResult
} from '@iserter/cli-agents'
import type { ProposalManifestRecord } from '../schemas/artifacts'
import type {
  AgentConfig,
  EffectiveSmartFlowsConfig,
  ReviewPassConfig
} from '../schemas/config'

export interface CrossReviewAssignment {
  targetProposalId: string
  authorAgentId: string
  authorFamily: CliModelFamily
  reviewerAgentId: string
  reviewerFamily: CliModelFamily
  sameFamilyWarning: boolean
}

/** No callable agent is left after walking the fallbacks. Maps to `agent-unavailable`. */
export class AgentUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AgentUnavailableError'
  }
}

/** A review pass has nobody left who did not author the reviewed work. */
export class NoReviewerAvailableError extends AgentUnavailableError {
  readonly passId: string

  constructor(passId: string, message: string) {
    super(message)
    this.name = 'NoReviewerAvailableError'
    this.passId = passId
  }
}

export function isAgentCallable(
  agentConfig: AgentConfig,
  detections: Partial<Record<CliProviderId, DetectionResult>>
): { ok: boolean; reason?: string } {
  const det = detections[agentConfig.provider]
  if (!det) return { ok: true }
  if (!det.installed) {
    return { ok: false, reason: `${agentConfig.provider} CLI is not installed.` }
  }
  if (det.versionTooOld) {
    return {
      ok: false,
      reason: `${agentConfig.provider} CLI ${det.version ?? ''} is older than ${det.minimumVersion ?? 'minimum'}.`
    }
  }
  if (det.authStatus === 'missing') {
    // Built-in OpenCode free models (`opencode/*-free`) work even without stored auth credentials
    if (
      agentConfig.provider === 'opencode' &&
      verifyOpenCodeModelSubscription(det, agentConfig.model).allowed
    ) {
      return { ok: true }
    }
    return {
      ok: false,
      reason: det.authDetail ?? `${agentConfig.provider} is not logged in.`
    }
  }
  if (agentConfig.requireSubscriptionAuth !== false) {
    if (agentConfig.provider === 'opencode') {
      const sub = verifyOpenCodeModelSubscription(det, agentConfig.model)
      if (!sub.allowed) return { ok: false, reason: sub.reason }
    } else if (det.authMethod === 'api-key') {
      return {
        ok: false,
        reason: `${agentConfig.provider} is authenticated with an API key rather than a vendor subscription.`
      }
    }
  }
  return { ok: true }
}

/**
 * Resolves `requestedAgentId` to itself if callable, or walks `config.fallbacks[requestedAgentId]`
 * (strictly honoring `avoidAgentIds` and preferring distinct-family candidates when `avoidFamily` is set).
 */
export function resolveCallableAgentId(params: {
  requestedAgentId: string
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
  avoidAgentIds?: Set<string>
  avoidFamily?: CliModelFamily
  /** Agents that wrote the work under review. Never selected. */
  authorAgentIds?: Iterable<string>
}): { agentId: string; agent: AgentConfig; usedFallback: boolean; fallbackReason?: string } {
  const { requestedAgentId, config, detections, avoidFamily } = params
  const authorIds = new Set(params.authorAgentIds)
  const avoidAgentIds = new Set([...(params.avoidAgentIds ?? []), ...authorIds])
  const primary = config.agents[requestedAgentId]
  if (!primary) {
    throw new Error(`Unknown agent '${requestedAgentId}' in smartflows.json`)
  }

  const primaryCheck = isAgentCallable(primary, detections)
  if (primaryCheck.ok && !avoidAgentIds.has(requestedAgentId)) {
    return { agentId: requestedAgentId, agent: primary, usedFallback: false }
  }

  const chain = config.fallbacks[requestedAgentId] ?? Object.keys(config.agents)
  const callableCandidates = chain
    .filter((id) => id !== requestedAgentId && !avoidAgentIds.has(id) && Boolean(config.agents[id]))
    .filter((id) => isAgentCallable(config.agents[id]!, detections).ok)

  const crossFamily = avoidFamily
    ? callableCandidates.find((id) => config.agents[id]!.family !== avoidFamily)
    : undefined
  const pickedId = crossFamily ?? callableCandidates[0]

  if (!pickedId) {
    throw new AgentUnavailableError(
      authorIds.has(requestedAgentId)
        ? `'${requestedAgentId}' wrote this work, and an agent cannot review its own work. No configured fallback agent is authenticated.`
        : `Agent '${requestedAgentId}' is unavailable (${primaryCheck.reason ?? 'excluded'}) and no configured fallback agent is authenticated.`
    )
  }

  return {
    agentId: pickedId,
    agent: config.agents[pickedId]!,
    usedFallback: true,
    fallbackReason: primaryCheck.reason
  }
}

export type ProposalForCrossReview = Pick<
  ProposalManifestRecord,
  'id' | 'agentId' | 'family' | 'configuredModel' | 'reportedModel'
>

/**
 * Enforces §3.1 step 3 cross-review pairing rules in code:
 * - Primary reviewer pool is the active planning team (`proposals` authors +
 *   `config.planning.proposals.agents`), so a 2-agent `plan-standard` run
 *   (`claude-opus` + `agy-gemini`) strictly pairs those 2 agents with each other
 *   and NEVER unexpectedly spawns a 3rd unrequested catalog agent (`opencode` / `codex`).
 * - Remaining catalog agents in `config.agents` serve purely as an overflow pool
 *   when the primary team lacks enough distinct-family peers (e.g. a 1-agent `propose --auto-review`).
 * - Never self-reviews; prefers distinct `family` first; tags `sameFamilyWarning: true`
 *   only when falling back to same-family different-harness peers.
 */
export function assignCrossReviewers(params: {
  proposals: Array<ProposalManifestRecord | ProposalForCrossReview>
  candidatePoolIds?: string[]
  reviewsPerProposal: number | 'all-peers'
  policy: 'different-family' | 'all-peers'
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
}): CrossReviewAssignment[] {
  const { proposals, config, detections } = params
  if (params.reviewsPerProposal === 0) return []

  const isCallableId = (id: string): boolean =>
    Boolean(config.agents[id] && isAgentCallable(config.agents[id]!, detections).ok)

  // Primary pool: ONLY the explicitly requested candidates, or the active batch/configured planners!
  const primaryPool = (
    params.candidatePoolIds && params.candidatePoolIds.length > 0
      ? params.candidatePoolIds
      : [...new Set([...proposals.map((s) => s.agentId), ...config.planning.proposals.agents])]
  ).filter(isCallableId)

  const primarySet = new Set(primaryPool)

  // Overflow pool: other configured agents in `smartflows.json`, used ONLY if `primaryPool`
  // doesn't have enough distinct-family peers (never under `"all-peers"` where "peers" = batch peers).
  const overflowPool =
    params.candidatePoolIds && params.candidatePoolIds.length > 0
      ? []
      : Object.keys(config.agents).filter((id) => !primarySet.has(id) && isCallableId(id))

  const assignments: CrossReviewAssignment[] = []
  let roundRobinOffset = 0

  for (const proposal of proposals) {
    const authorId = proposal.agentId
    const authorFamily = proposal.family

    const filterValidPeers = (pool: string[]): string[] =>
      pool.filter((candId) => {
        if (candId === authorId) return false
        const cand = config.agents[candId]!
        if (
          cand.provider === config.agents[authorId]?.provider &&
          (cand.model === proposal.reportedModel || cand.model === proposal.configuredModel)
        ) {
          return false
        }
        return true
      })

    const primaryPeers = filterValidPeers(primaryPool)
    const overflowPeers = filterValidPeers(overflowPool)

    const primaryDistinct = primaryPeers.filter((id) => config.agents[id]!.family !== authorFamily)
    const overflowDistinct = overflowPeers.filter((id) => config.agents[id]!.family !== authorFamily)

    const rotate = (arr: string[]): string[] =>
      arr.length > 0 ? arr.map((_, i) => arr[(i + roundRobinOffset) % arr.length]!) : []

    // Rotate within primary planners FIRST; overflow distinct peers only append after all primary distinct peers!
    const rotatedPrimaryDistinct = rotate(primaryDistinct)
    roundRobinOffset += 1

    const sameFamilyDifferentHarnessPeers = [
      ...primaryPeers,
      ...(params.reviewsPerProposal === 'all-peers' ? [] : overflowPeers)
    ].filter(
      (id) =>
        config.agents[id]!.family === authorFamily &&
        config.agents[id]!.provider !== config.agents[authorId]?.provider
    )

    const allowSameFamily =
      params.reviewsPerProposal === 'all-peers' || params.policy === 'all-peers'

    const distinctCandidates =
      params.reviewsPerProposal === 'all-peers'
        ? rotatedPrimaryDistinct
        : [...rotatedPrimaryDistinct, ...overflowDistinct]

    const orderedCandidates: Array<{ id: string; sameFamilyWarning: boolean }> = [
      ...distinctCandidates.map((id) => ({ id, sameFamilyWarning: false })),
      ...(allowSameFamily || distinctCandidates.length === 0
        ? sameFamilyDifferentHarnessPeers.map((id) => ({ id, sameFamilyWarning: true }))
        : [])
    ]

    const targetCount =
      params.reviewsPerProposal === 'all-peers'
        ? orderedCandidates.length
        : Math.min(params.reviewsPerProposal, orderedCandidates.length)

    for (let i = 0; i < targetCount; i++) {
      const picked = orderedCandidates[i]!
      assignments.push({
        targetProposalId: proposal.id,
        authorAgentId: authorId,
        authorFamily,
        reviewerAgentId: picked.id,
        reviewerFamily: config.agents[picked.id]!.family,
        sameFamilyWarning: picked.sameFamilyWarning
      })
    }
  }

  return assignments
}

export interface PassReviewer {
  agentId: string
  family: CliModelFamily
  /** The reviewer shares the author's model family. */
  sameFamilyWarning: boolean
}

export interface PassReviewerParams {
  pass: ReviewPassConfig
  /** The agent that actually produced the work, after any fallback. */
  authorAgentId: string
  authorFamily: CliModelFamily
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
  /** Wording for error messages only. */
  context: { subject: string; authorRole: string }
  /** Agents that are not selected for another reason, such as an earlier failure. */
  avoidAgentIds?: Iterable<string>
  /** Further authors of the same work. Never selected, like `authorAgentId`. */
  authorAgentIds?: Iterable<string>
}

/**
 * Selects reviewers for one pass over any authored work, preferring active
 * `planning.proposals.agents` peers before inactive catalog agents. Cross-family
 * agents win; another CLI of the author's family is used only when none is callable.
 * Never returns an author. Throws `NoReviewerAvailableError` when nobody is left.
 */
export function selectPassReviewers(params: PassReviewerParams): PassReviewer[] {
  // Two configured reviewers can fall back to the same agent, which should review once.
  return [...new Set(pickPassReviewerIds(params))].map((agentId) => {
    const family = params.config.agents[agentId]!.family
    return { agentId, family, sameFamilyWarning: family === params.authorFamily }
  })
}

/** `selectPassReviewers` for the Master Plan, whose author is the synthesizer. */
export function selectMasterPassReviewers(params: {
  pass: ReviewPassConfig
  synthesizerAgentId: string
  synthesizerFamily: CliModelFamily
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
}): string[] {
  return pickPassReviewerIds({
    pass: params.pass,
    authorAgentId: params.synthesizerAgentId,
    authorFamily: params.synthesizerFamily,
    config: params.config,
    detections: params.detections,
    context: { subject: 'Master Plan', authorRole: 'synthesizer' }
  })
}

function pickPassReviewerIds(params: PassReviewerParams): string[] {
  const { pass, authorAgentId, authorFamily, config, detections, context } = params
  const authorIds = new Set([authorAgentId, ...(params.authorAgentIds ?? [])])
  const excludedIds = new Set([...authorIds, ...(params.avoidAgentIds ?? [])])

  if (Array.isArray(pass.reviewers)) {
    return pass.reviewers.map((id) => {
      try {
        return resolveCallableAgentId({
          requestedAgentId: id,
          config,
          detections,
          avoidAgentIds: excludedIds,
          authorAgentIds: authorIds,
          avoidFamily: authorFamily
        }).agentId
      } catch (err) {
        if (err instanceof AgentUnavailableError) {
          throw new NoReviewerAvailableError(pass.id, err.message)
        }
        throw err
      }
    })
  }

  // Order active planners ahead of extra catalog agents
  const orderedIds = [
    ...new Set([...config.planning.proposals.agents, ...Object.keys(config.agents)])
  ]
  const allCallable = orderedIds.filter(
    (id) => !excludedIds.has(id) && config.agents[id] && isAgentCallable(config.agents[id]!, detections).ok
  )
  const crossFamily = allCallable.filter((id) => config.agents[id]!.family !== authorFamily)
  const sameFamilyOtherCli = allCallable.filter(
    (id) =>
      config.agents[id]!.family === authorFamily &&
      config.agents[id]!.provider !== config.agents[authorAgentId]?.provider
  )

  if (pass.reviewers === 'all-peers') {
    const activeSet = new Set(config.planning.proposals.agents)
    const activePeers = [...crossFamily, ...sameFamilyOtherCli].filter((id) => activeSet.has(id))
    const peers = activePeers.length > 0 ? activePeers : [...crossFamily, ...sameFamilyOtherCli]
    if (peers.length === 0) {
      throw new NoReviewerAvailableError(
        pass.id,
        `No callable peer reviewer available for ${context.subject} pass '${pass.id}' (${context.authorRole}: '${authorAgentId}').`
      )
    }
    return peers
  }

  const count = pass.count ?? 1
  const pool = crossFamily.length > 0 ? crossFamily : sameFamilyOtherCli
  if (pool.length === 0) {
    throw new NoReviewerAvailableError(
      pass.id,
      `No callable cross-family reviewer available for ${context.subject} pass '${pass.id}' (${context.authorRole}: '${authorAgentId}', family: '${authorFamily}').`
    )
  }
  return pool.slice(0, count)
}
