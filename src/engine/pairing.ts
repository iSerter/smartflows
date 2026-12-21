import {
  verifyOpenCodeModelSubscription,
  type CliModelFamily,
  type CliProviderId,
  type DetectionResult
} from '@iserter/cli-agents'
import type { SuggestionManifestRecord } from '../schemas/artifacts'
import type {
  AgentConfig,
  EffectiveSmartFlowsConfig,
  ReviewPassConfig
} from '../schemas/config'

export interface CrossReviewAssignment {
  targetSuggestionId: string
  authorAgentId: string
  authorFamily: CliModelFamily
  reviewerAgentId: string
  reviewerFamily: CliModelFamily
  sameFamilyWarning: boolean
}

/**
 * Checks whether a configured agent is ready and compliant with subscription-only
 * policy (`H1` / §2.1).
 */
export function isAgentCallable(
  agentConfig: AgentConfig,
  detections: Partial<Record<CliProviderId, DetectionResult>>
): { ok: boolean; reason?: string } {
  const det = detections[agentConfig.provider]
  if (!det) return { ok: true } // Unknown detection map -> allow attempt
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
 * (preferring distinct-family candidates when `avoidFamily` is provided).
 */
export function resolveCallableAgentId(params: {
  requestedAgentId: string
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
  avoidAgentIds?: Set<string>
  avoidFamily?: CliModelFamily
}): { agentId: string; agent: AgentConfig; usedFallback: boolean; fallbackReason?: string } {
  const { requestedAgentId, config, detections, avoidAgentIds, avoidFamily } = params
  const primary = config.agents[requestedAgentId]
  if (!primary) {
    throw new Error(`Unknown agent '${requestedAgentId}' in smartflows.json`)
  }

  const primaryCheck = isAgentCallable(primary, detections)
  if (primaryCheck.ok && !avoidAgentIds?.has(requestedAgentId)) {
    return { agentId: requestedAgentId, agent: primary, usedFallback: false }
  }

  const chain = config.fallbacks[requestedAgentId] ?? Object.keys(config.agents)
  const callableCandidates = chain
    .filter((id) => id !== requestedAgentId && !avoidAgentIds?.has(id) && Boolean(config.agents[id]))
    .filter((id) => isAgentCallable(config.agents[id]!, detections).ok)

  // Prefer different family if avoidFamily is specified
  const crossFamily = avoidFamily
    ? callableCandidates.find((id) => config.agents[id]!.family !== avoidFamily)
    : undefined
  const pickedId = crossFamily ?? callableCandidates[0]

  if (!pickedId) {
    throw new Error(
      `Agent '${requestedAgentId}' is unavailable (${primaryCheck.reason ?? 'excluded'}) and no configured fallback agent is authenticated.`
    )
  }

  return {
    agentId: pickedId,
    agent: config.agents[pickedId]!,
    usedFallback: true,
    fallbackReason: primaryCheck.reason
  }
}

/**
 * Enforces §3.1 step 3 cross-review pairing rules in code:
 * (a) Never self-review (`reviewer.agentId !== author.agentId`, and never same
 *     provider+reportedModel).
 * (b) Assign distinct `family` reviewers first.
 * (c) Under `"all-peers"`, if two agents share a model family across different CLIs,
 *     assign same-family different-harness review last and tag `sameFamilyWarning: true`.
 */
export function assignCrossReviewers(params: {
  suggestions: SuggestionManifestRecord[]
  candidatePoolIds?: string[]
  reviewsPerSuggestion: number | 'all-peers'
  policy: 'different-family' | 'all-peers'
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
}): CrossReviewAssignment[] {
  const { suggestions, config, detections } = params
  if (params.reviewsPerSuggestion === 0) return []

  // Build pool of callable agents (suggested planners first, then remaining configured agents)
  const basePool =
    params.candidatePoolIds && params.candidatePoolIds.length > 0
      ? params.candidatePoolIds
      : [
          ...new Set([
            ...suggestions.map((s) => s.agentId),
            ...config.planning.suggestions.agents,
            ...Object.keys(config.agents)
          ])
        ]

  const callablePool = basePool.filter(
    (id) => config.agents[id] && isAgentCallable(config.agents[id]!, detections).ok
  )

  const assignments: CrossReviewAssignment[] = []
  let roundRobinOffset = 0

  for (const sug of suggestions) {
    const authorId = sug.agentId
    const authorFamily = sug.family

    const peers = callablePool.filter((candId) => {
      if (candId === authorId) return false
      const cand = config.agents[candId]!
      // Never allow same CLI binary + identical model even under two aliases
      if (
        cand.provider === config.agents[authorId]?.provider &&
        (cand.model === sug.reportedModel || cand.model === sug.configuredModel)
      ) {
        return false
      }
      return true
    })

    const distinctFamilyPeers = peers.filter((id) => config.agents[id]!.family !== authorFamily)
    const sameFamilyDifferentHarnessPeers = peers.filter(
      (id) =>
        config.agents[id]!.family === authorFamily &&
        config.agents[id]!.provider !== config.agents[authorId]?.provider
    )

    // Rotate distinct-family peers fairly across suggestions
    const rotatedDistinct =
      distinctFamilyPeers.length > 0
        ? distinctFamilyPeers.map(
            (_, i) => distinctFamilyPeers[(i + roundRobinOffset) % distinctFamilyPeers.length]!
          )
        : []
    roundRobinOffset += 1

    const allowSameFamily =
      params.reviewsPerSuggestion === 'all-peers' || params.policy === 'all-peers'

    const orderedCandidates: Array<{ id: string; sameFamilyWarning: boolean }> = [
      ...rotatedDistinct.map((id) => ({ id, sameFamilyWarning: false })),
      ...(allowSameFamily || rotatedDistinct.length === 0
        ? sameFamilyDifferentHarnessPeers.map((id) => ({ id, sameFamilyWarning: true }))
        : [])
    ]

    const targetCount =
      params.reviewsPerSuggestion === 'all-peers'
        ? orderedCandidates.length
        : Math.min(params.reviewsPerSuggestion, orderedCandidates.length)

    for (let i = 0; i < targetCount; i++) {
      const picked = orderedCandidates[i]!
      assignments.push({
        targetSuggestionId: sug.id,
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

/**
 * Selects reviewer agent IDs for a `ReviewPassConfig` on the Master Plan,
 * enforcing cross-family separation from `synthesizerAgentId` (`R2-B2` / `R3-B1`).
 */
export function selectMasterPassReviewers(params: {
  pass: ReviewPassConfig
  synthesizerAgentId: string
  synthesizerFamily: CliModelFamily
  config: EffectiveSmartFlowsConfig
  detections: Partial<Record<CliProviderId, DetectionResult>>
}): string[] {
  const { pass, synthesizerAgentId, synthesizerFamily, config, detections } = params

  if (Array.isArray(pass.reviewers)) {
    return pass.reviewers.map(
      (id) =>
        resolveCallableAgentId({
          requestedAgentId: id,
          config,
          detections,
          avoidAgentIds: new Set([synthesizerAgentId]),
          avoidFamily: synthesizerFamily
        }).agentId
    )
  }

  const allCallable = Object.keys(config.agents).filter(
    (id) => id !== synthesizerAgentId && isAgentCallable(config.agents[id]!, detections).ok
  )
  const crossFamily = allCallable.filter((id) => config.agents[id]!.family !== synthesizerFamily)
  const sameFamilyOtherCli = allCallable.filter(
    (id) =>
      config.agents[id]!.family === synthesizerFamily &&
      config.agents[id]!.provider !== config.agents[synthesizerAgentId]?.provider
  )

  if (pass.reviewers === 'all-peers') {
    const peers = [...crossFamily, ...sameFamilyOtherCli]
    if (peers.length === 0) {
      throw new Error(
        `No callable peer reviewer available for Master Plan pass '${pass.id}' (synthesizer: '${synthesizerAgentId}').`
      )
    }
    return peers
  }

  // 'different-family'
  const count = pass.count ?? 1
  const pool = crossFamily.length > 0 ? crossFamily : sameFamilyOtherCli
  if (pool.length === 0) {
    throw new Error(
      `No callable cross-family reviewer available for Master Plan pass '${pass.id}' (synthesizer: '${synthesizerAgentId}', family: '${synthesizerFamily}').`
    )
  }
  return pool.slice(0, count)
}
