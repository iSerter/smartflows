import type { CliAgentRegistry } from '@iserter/cli-agents'
import type { AgentConfig, EffectiveSmartFlowsConfig, ReviewPassConfig } from '../../schemas/config'
import type { BuildRecord, LandingRecord } from '../../schemas/implementation'
import { NoReviewerAvailableError, isAgentCallable, selectPassReviewers } from '../pairing'
import { recordNumber, type ImplementationRecords } from './records'

/** Who may review whose work. The reviewer and the preflight check share these rules. */

type Detections = Partial<Awaited<ReturnType<CliAgentRegistry['detectAll']>>>

// ── Authors ────────────────────────────────────────────────────────────

/** An agent that changed nothing is an author only when it answered findings. */
const wrote = (build: BuildRecord): boolean =>
  build.treeSha !== build.startTreeSha || (build.report?.findingsLedgerEntries.length ?? 0) > 0

/**
 * Agents that wrote any part of the landed build chains of these scopes, including fallbacks
 * and earlier repairs, most recent first.
 */
export function collectLandedAuthors(
  records: { build: BuildRecord[]; landing: LandingRecord[] },
  scopeIds: Iterable<string>
): string[] {
  const chain: BuildRecord[] = []
  for (const scopeId of new Set(scopeIds)) {
    const landed = records.landing
      .filter((l) => l.scopeId === scopeId)
      .map((l) => recordNumber(l.buildId))
    if (landed.length === 0) continue
    const end = Math.max(...landed)
    const builds = records.build.filter((b) => b.scopeId === scopeId && recordNumber(b.id) <= end)
    // A fresh start threw the earlier work away.
    const start = builds.findLast((b) => b.cause === 'initial')
    const first = start ? recordNumber(start.id) : 0
    chain.push(...builds.filter((b) => recordNumber(b.id) >= first && wrote(b)))
  }
  chain.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
  return [...new Set(chain.map((b) => b.agentId))]
}

// ── Choosing reviewers ─────────────────────────────────────────────────

export interface Assignment {
  agentId: string
  /** Configured reviewers this agent stands for. More than one after shared fallbacks. */
  slots: number
  /** Only this agent can withdraw its earlier rejection of the same tree. */
  fixed: boolean
}

export interface AuthorRules {
  primaryId: string
  primaryFamily: AgentConfig['family']
  families: Set<AgentConfig['family']>
  /** Authors, and agents of an author's family that use the same CLI. */
  forbidden: Set<string>
  /** Every agent of any author's family. */
  relatives: Set<string>
}

export function authorRules(
  config: EffectiveSmartFlowsConfig,
  records: Pick<ImplementationRecords, 'build'>,
  authorAgentIds: string[]
): AuthorRules {
  const authors = authorAgentIds.map((id) => {
    // The build says what really ran, even if the configuration changed since.
    const family =
      records.build.findLast((b) => b.agentId === id)?.family ?? config.agents[id]?.family
    if (!family) throw new Error(`The model family of author '${id}' is unknown`)
    return { id, family, provider: config.agents[id]?.provider }
  })
  const primary = authors[0]
  if (!primary) throw new Error('A review needs at least one author')
  const agents = Object.entries(config.agents)
  const idsWhere = (test: (agent: AgentConfig, author: (typeof authors)[number]) => boolean) =>
    agents.filter(([, agent]) => authors.some((a) => test(agent, a))).map(([id]) => id)
  return {
    primaryId: primary.id,
    primaryFamily: primary.family,
    families: new Set(authors.map((a) => a.family)),
    forbidden: new Set([
      ...authorAgentIds,
      ...idsWhere(
        (agent, a) => agent.family === a.family && (!a.provider || agent.provider === a.provider)
      )
    ]),
    relatives: new Set(idsWhere((agent, a) => agent.family === a.family))
  }
}

/** Throws `NoReviewerAvailableError` when the round cannot be filled as configured. */
export function assignReviewers(params: {
  config: EffectiveSmartFlowsConfig
  detections: Detections
  pass: ReviewPassConfig
  rules: AuthorRules
  authorAgentIds: string[]
  /** Reviewers whose rejection of this exact tree still stands. */
  standing: string[]
  subject: string
}): Assignment[] {
  const { config, detections, pass, rules, standing } = params
  const authors = new Set(params.authorAgentIds)
  const select = (
    reviewers: ReviewPassConfig['reviewers'],
    count: number | undefined,
    avoid: Iterable<string>
  ): string[] =>
    selectPassReviewers({
      pass: { ...pass, reviewers, count },
      authorAgentId: rules.primaryId,
      authorFamily: rules.primaryFamily,
      config,
      detections,
      context: { subject: params.subject, authorRole: 'builder' },
      authorAgentIds: authors,
      avoidAgentIds: avoid
    }).map((r) => r.agentId)
  /** First result among ever weaker rules. */
  const selectFirst = (
    reviewers: ReviewPassConfig['reviewers'],
    count: number | undefined,
    tiers: Array<Iterable<string>>
  ): string[] => {
    for (const [i, avoid] of tiers.entries()) {
      try {
        return select(reviewers, count, avoid)
      } catch (err) {
        if (!(err instanceof NoReviewerAvailableError) || i === tiers.length - 1) throw err
      }
    }
    return []
  }

  for (const id of standing) {
    const agent = config.agents[id]
    if (!agent || authors.has(id) || !isAgentCallable(agent, detections).ok) {
      throw new NoReviewerAvailableError(
        pass.id,
        `Reviewer '${id}' rejected this exact tree in pass '${pass.id}' and cannot be asked again.`
      )
    }
  }

  const chosen: string[] = []
  if (Array.isArray(pass.reviewers)) {
    const listed = pass.reviewers
    for (const id of listed) {
      // The person's own choice wins over the family rule. Its fallback has to follow it.
      const except = (ids: Iterable<string>): string[] => [...ids].filter((x) => x !== id)
      const taken = except([...chosen, ...listed])
      chosen.push(
        ...selectFirst([id], undefined, [
          [...except(rules.relatives), ...except(rules.forbidden), ...taken],
          [...except(rules.forbidden), ...taken],
          except(rules.forbidden)
        ])
      )
    }
  } else if (pass.reviewers === 'all-peers') {
    chosen.push(...select('all-peers', undefined, rules.forbidden))
  } else {
    const count = pass.count ?? 1
    chosen.push(...standing)
    while (chosen.length < count) {
      chosen.push(
        ...selectFirst('different-family', count - chosen.length, [
          [...rules.relatives, ...chosen],
          [...rules.forbidden, ...chosen]
        ])
      )
    }
  }

  const extra = standing.filter((id) => !chosen.includes(id))
  return [...new Set([...chosen, ...extra])].map((agentId) => ({
    agentId,
    // One shared fallback reviews once, but the round needs a record per listed reviewer.
    slots: Math.max(1, chosen.filter((id) => id === agentId).length),
    fixed: standing.includes(agentId)
  }))
}
