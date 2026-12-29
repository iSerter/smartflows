import fs from 'node:fs'
import path from 'node:path'
import type { TaskGraphArtifact } from '../schemas/artifacts'
import { DEFAULT_TARGET_SUBTASKS, type TargetSubtasks } from '../schemas/subtaskSizing'
import { REQUIRED_PLAN_HEADINGS, type ParsedHeading } from './headings'
import { AGENT_SETTINGS_GLOBS } from './implementation/contracts'
import { fenceUntrusted } from './implementation/prompts'
import type { ActiveRequiredFinding } from './findingsLedgerVerifier'

export const BUILTIN_RUBRICS: Record<string, { title: string; instructions: string }> = {
  'builtin:cross-review': {
    title: 'Cross-Family Plan Review & Design-Fork Comparison',
    instructions: [
      '1. Fact-check concrete claims against the actual repository files (`data/00-context.json` and codebase): verify cited file paths, symbols, package scripts, and CLI flags.',
      '2. Identify missing edge cases, concurrency races, security/sandbox escapes, or unspoken assumptions (`BLOCKER`, `MAJOR`, `MODERATE`, `MINOR`).',
      '3. Extract high-leverage `mustAdoptIdeas[]` from the target proposal (or sibling plans) that any final Master Plan must preserve.',
      '4. Compare the target proposal against sibling completed proposals in the batch and document incompatible `designForks[]` with a justified recommendation.'
    ].join('\n')
  },
  'builtin:plan-sufficiency': {
    title: 'Master Plan Sufficiency, Completeness & Findings Ledger Spot-Check',
    instructions: [
      '1. Verify `02-master-plan.md` is concrete enough for deterministic subtask decomposition with zero hand-waving around data contracts, file paths, error handling, concurrency, or verification.',
      '2. Perform an **Adoption Spot-Check**: sample `adopted` entries in `data/02-findings-ledger.json` and verify that each item genuinely appears in substance under its cited `targetHeading` in `02-master-plan.md` (not merely listed in the ledger while omitted from the prose).',
      '3. Set `approved: true` ONLY if zero `BLOCKER` or `MAJOR` issues remain; otherwise set `approved: false` and emit actionable `blockingIssues[]`.'
    ].join('\n')
  },
  'builtin:security': {
    title: 'Security, Isolation, Subscription & Trust-Boundary Audit',
    instructions: [
      '1. Audit environment variable handling, subscription-only compliance (zero raw AI API-key usage or OAuth token extraction), subprocess isolation, and read-only tool boundaries.',
      '2. Audit localhost/network endpoints for CSRF, DNS rebinding, token leakage, and untrusted prompt-injection exfiltration paths.',
      '3. When reviewing a plan, perform an **Adoption Spot-Check** on security-related `adopted` findings ledger entries under their cited `targetHeading`s.',
      '4. When reviewing code, trace untrusted input through the changed lines to every subprocess, file path, query, template and network call, and check for committed secrets, missing authorization and unsafe new dependencies. Anchor each finding to a `code_location`.',
      '5. Set `approved: true` ONLY if zero `BLOCKER` or `MAJOR` security gaps exist.'
    ].join('\n')
  },
  'builtin:code-review': {
    title: 'Subtask Code Review: Correctness, Contract & Tests',
    instructions: [
      '1. Verify the diff delivers what the subtask spec and approved plan ask for: missing behaviour, wrong contracts, and work that belongs to another subtask.',
      '2. Look for real defects: broken edge cases, error handling, races, resource leaks, data loss, and regressions in callers of the changed code. Read the surrounding files, not only the diff.',
      '3. Check that tests exercise the new behaviour and would fail without it. Flag weakened, skipped or deleted tests.',
      '4. Anchor every finding with `{ "kind": "code_location", "file": "<repo path>", "startLine": <n>, "endLine": <n> }`. Do not report style preferences as `BLOCKER` or `MAJOR`.',
      '5. Set `approved: true` ONLY if zero `BLOCKER` or `MAJOR` findings remain.'
    ].join('\n')
  },
  'builtin:integration-review': {
    title: 'Wave Integration Review: Combined Behaviour Across Subtasks',
    instructions: [
      '1. Review the landed subtasks of this wave together. Each was already reviewed alone, so focus on what only shows up in combination.',
      '2. Check that shared contracts are used the same way on both sides: types, schemas, error shapes, configuration keys, naming and call order.',
      '3. Look for duplicated or contradictory implementations, unwired code, and behaviour that one subtask changed under another.',
      '4. Check that later waves can build on this state as the approved plan expects.',
      '5. Anchor every finding with `{ "kind": "code_location", "file": "<repo path>", "startLine": <n>, "endLine": <n> }`.',
      '6. Set `approved: true` ONLY if zero `BLOCKER` or `MAJOR` findings remain.'
    ].join('\n')
  }
}

export function loadRubricText(rubricSpec: string, repoRoot: string): string {
  const builtin = BUILTIN_RUBRICS[rubricSpec]
  if (builtin) {
    return `### Rubric: ${builtin.title} (\`${rubricSpec}\`)\n\n${builtin.instructions}`
  }

  const candidatePath = path.resolve(repoRoot, rubricSpec)
  if (!candidatePath.startsWith(path.resolve(repoRoot)) || !fs.existsSync(candidatePath)) {
    throw new Error(
      `Unknown rubric '${rubricSpec}'. Use one of ${Object.keys(BUILTIN_RUBRICS).join(', ')} or a relative markdown path inside the repository (e.g. prompts/security.md).`
    )
  }
  return fs.readFileSync(candidatePath, 'utf-8')
}

export function buildClarifyPrompt(slug: string, tasksDir: string): string {
  const taskRel = `${tasksDir}/${slug}`
  return [
    `Inspect \`${taskRel}/00-task-brief.md\` and \`${taskRel}/data/00-context.json\` (plus any relevant repository files or extracted frames in \`${taskRel}/.smartflows/assets/\`).`,
    'Determine ONLY whether there are critical product, UX, or scope ambiguities that reading the codebase CANNOT answer.',
    '- NEVER ask questions whose answers can be discovered by reading existing code, configs, or docs.',
    '- If the brief and codebase are sufficient to write concrete engineering plans, return `{ "questions": [] }`.',
    '- Otherwise return at most 4 multiple-choice questions, each with clear `options` and a sensible `defaultOption`.'
  ].join('\n')
}

export function buildPlanProposalPrompt(params: {
  slug: string
  tasksDir: string
  proposalId: string
  blind: boolean
  hasScopedNotes: boolean
  hasClarifications: boolean
  missingHeadingsRetry?: string[]
}): string {
  const taskRel = `${params.tasksDir}/${params.slug}`
  const requiredList = REQUIRED_PLAN_HEADINGS.map((h) => `- \`## ${h}\``).join('\n')

  const lines = [
    `You are authoring Plan Proposal \`${params.proposalId}\` for task \`${params.slug}\` in read-only mode.`,
    `Read \`${taskRel}/00-task-brief.md\` and \`${taskRel}/data/00-context.json\`${params.hasClarifications ? `, \`${taskRel}/00-clarifications.md\`` : ''}${params.hasScopedNotes ? `, and \`${taskRel}/notes-for-run.md\`` : ''}.`,
    `If media frames are listed in \`00-context.json\` under \`${taskRel}/.smartflows/assets/\`, inspect them directly.`,
    params.blind
      ? 'You are running in BLIND isolation: inspect the repository inside your current working directory only; do NOT attempt to access paths outside this workspace.'
      : `Also inspect the existing active proposals and reviews inside \`${taskRel}/\` to build upon their strongest ideas and address open findings.`,
    '',
    'Return ONLY the complete native Markdown document for the plan (do NOT wrap the document in JSON or an outer markdown code fence).',
    'Your Markdown plan MUST include all 7 of these `##` section headings (numbered prefixes like `## 1. Problem & Constraints` are allowed):',
    requiredList
  ]

  if (params.missingHeadingsRetry && params.missingHeadingsRetry.length > 0) {
    lines.push(
      '',
      `IMPORTANT RETRY FIX: Your previous draft was missing these required \`##\` headings: ${params.missingHeadingsRetry.map((h) => `\`## ${h}\``).join(', ')}. Emit the full complete Markdown plan including every required heading.`
    )
  }

  return lines.join('\n')
}

export function buildProposalReviewPrompt(params: {
  slug: string
  tasksDir: string
  reviewId: string
  targetProposalId: string
  targetRelPath: string
  siblingRelPaths: string[]
  rubricText: string
  hasScopedNotes: boolean
}): string {
  const taskRel = `${params.tasksDir}/${params.slug}`
  return [
    `You are conducting Cross-Review \`${params.reviewId}\` targeting Plan Proposal \`${params.targetProposalId}\` (\`${taskRel}/${params.targetRelPath}\`).`,
    `Read \`${taskRel}/00-task-brief.md\`, \`${taskRel}/data/00-context.json\`, and the target proposal \`${taskRel}/${params.targetRelPath}\`.`,
    params.siblingRelPaths.length > 0
      ? `Also read sibling completed proposals (${params.siblingRelPaths.map((p) => `\`${taskRel}/${p}\``).join(', ')}) so you can compare competing designs in \`designForks[]\` and extract cross-plan \`mustAdoptIdeas[]\`.`
      : 'There are no sibling proposals in this batch (`designForks` may be `[]`).',
    params.hasScopedNotes
      ? `Incorporate the human directives in \`${taskRel}/notes-for-run.md\`.`
      : '',
    '',
    params.rubricText,
    '',
    `Assign stable prefixed IDs to findings (e.g. \`${params.reviewId}-F01\`) and must-adopt ideas (e.g. \`${params.reviewId}-A01\`), with \`anchor: { "kind": "plan_section", "targetId": "${params.targetProposalId}", "heading": "<section heading>" }\`.`,
    'Return valid JSON matching the requested JSON Schema.'
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildSynthesisStepAPrompt(params: {
  slug: string
  tasksDir: string
  activeFindings: ActiveRequiredFinding[]
  hasPriorMaster: boolean
  hasScopedNotes: boolean
  revisionReason?: string
  missingHeadingsRetry?: string[]
}): string {
  const taskRel = `${params.tasksDir}/${params.slug}`
  const requiredList = REQUIRED_PLAN_HEADINGS.map((h) => `- \`## ${h}\``).join('\n')
  const findingsDigest =
    params.activeFindings.length > 0
      ? params.activeFindings
          .map(
            (f) =>
              `- \`${f.id}\` (${f.sourceId}, ${f.kind}${f.severity ? `/${f.severity}` : ''}): ${f.title}`
          )
          .join('\n')
      : '- (No active BLOCKER/MAJOR findings or must-adopt items)'

  return [
    `You are synthesizing the authoritative \`02-master-plan.md\` for task \`${params.slug}\` in read-only mode (Step A: Native Markdown).`,
    `Read \`${taskRel}/00-task-brief.md\`, \`${taskRel}/data/00-context.json\`, all active \`01-plan-proposal-*.md\` files, and all review records inside \`${taskRel}/\`.`,
    params.hasPriorMaster
      ? `Read the current \`${taskRel}/02-master-plan.md\` and \`${taskRel}/data/02-findings-ledger.json\` and preserve previously verified strengths while applying revisions.`
      : '',
    params.hasScopedNotes ? `Honor every human directive in \`${taskRel}/notes-for-run.md\`.` : '',
    params.revisionReason ? `\nRevision Focus:\n${params.revisionReason}\n` : '',
    '',
    'Every active `must_adopt` idea and `BLOCKER`/`MAJOR` finding below must either be substantively integrated under a clear `#`/`##`/`###` heading in `02-master-plan.md` or consciously rejected with strong engineering rationale in Step B:',
    findingsDigest,
    '',
    ' Your native Markdown output MUST include all 7 required `##` headings:',
    requiredList,
    ...(params.missingHeadingsRetry && params.missingHeadingsRetry.length > 0
      ? [
          '',
          `RETRY FIX REQUIRED: Your previous draft was missing: ${params.missingHeadingsRetry.map((h) => `\`## ${h}\``).join(', ')}. Output the full Master Plan Markdown with all 7 headings.`
        ]
      : []),
    '',
    'Return ONLY the complete native Markdown of `02-master-plan.md` (no JSON wrapper).'
  ]
    .filter(Boolean)
    .join('\n')
}

export function buildSynthesisStepBPrompt(params: {
  masterPlanMarkdown: string
  parsedHeadings: ParsedHeading[]
  activeFindings: ActiveRequiredFinding[]
  validNoteIds: string[]
  retryViolations?: string[]
}): string {
  const headingLines = params.parsedHeadings
    .filter((h) => h.level <= 3)
    .map((h) => `- ${h.rawLine}`)
    .join('\n')

  const requiredLines =
    params.activeFindings.length > 0
      ? params.activeFindings
          .map(
            (f) =>
              `- findingId: "${f.id}" | sourceId: "${f.sourceId}" | kind: "${f.kind}" | title: ${JSON.stringify(f.title)}`
          )
          .join('\n')
      : '- (None — return `entries: []`)'

  return [
    'Now produce Step B: the structured Findings Ledger (`02-findings-ledger.json`) and Architectural Decisions (`02-decisions.json`) matching the exact `02-master-plan.md` just authored.',
    '',
    'Exact `#` / `##` / `###` headings parsed from `02-master-plan.md` (every `"adopted"` entry MUST set `targetHeading` to one of these exact strings, and `summaryOfChange` MUST be >= 20 characters):',
    headingLines || '- (none)',
    '',
    'Every single `ActiveRequiredFinding` below MUST appear in `entries[]`:',
    '- If `"adopted"`: set `targetHeading` to an exact heading from the list above and `summaryOfChange` (>= 20 chars).',
    '- If `"rejected"`: set `rationale` (>= 40 chars explaining why it was rejected).',
    `- If \`"superseded_by_human_note"\`: set \`noteId\` to one of [${params.validNoteIds.join(', ') || 'none'}] and \`rationale\` (>= 20 chars).`,
    '',
    'Required Findings List:',
    requiredLines,
    ...(params.retryViolations && params.retryViolations.length > 0
      ? [
          '',
          'CRITICAL FINDINGS LEDGER VERIFIER ERRORS FROM PREVIOUS ATTEMPT — FIX ALL OF THESE:',
          ...params.retryViolations.map((v) => `- ${v}`)
        ]
      : []),
    '',
    'Reference `02-master-plan.md` text:',
    '---',
    params.masterPlanMarkdown,
    '---',
    'Return valid JSON matching the requested JSON Schema.'
  ].join('\n')
}

export function buildMasterReviewPrompt(params: {
  slug: string
  tasksDir: string
  reviewId: string
  passId?: string
  rubricText: string
  diffSincePass1?: string
  hasScopedNotes: boolean
}): string {
  const taskRel = `${params.tasksDir}/${params.slug}`
  return [
    `You are executing Master Plan Review \`${params.reviewId}\`${params.passId ? ` (Pass \`${params.passId}\`)` : ''} in read-only mode.`,
    `Inspect \`${taskRel}/00-task-brief.md\`, \`${taskRel}/02-master-plan.md\`, \`${taskRel}/data/02-findings-ledger.json\`, \`${taskRel}/data/02-decisions.json\`, and \`${taskRel}/data/00-context.json\`.`,
    params.hasScopedNotes ? `Also honor \`${taskRel}/notes-for-run.md\`.` : '',
    params.diffSincePass1
      ? [
          '',
          '### Markdown Diff Since Pass 1 Verified Baseline (Regression Spot-Check)',
          'Verify these recent revisions did not introduce regressions against earlier passes:',
          '```diff',
          params.diffSincePass1.slice(0, 15_000),
          '```'
        ].join('\n')
      : '',
    '',
    params.rubricText,
    '',
    `Assign stable IDs (e.g. \`${params.reviewId}-B01\`) to any \`blockingIssues[]\`, with \`anchor: { "kind": "plan_section", "targetId": "02-master-plan.md", "heading": "<section heading>" }\`.`,
    'Return valid JSON matching the requested JSON Schema.'
  ]
    .filter(Boolean)
    .join('\n')
}

function hotFilesRule(hotFiles: string[] | undefined): string[] {
  if (!hotFiles || hotFiles.length === 0) return []
  return [
    `- Any subtask may touch these hot files when it has to (for example to add a dependency): ${hotFiles.map((f) => `\`${f}\``).join(', ')}. Do NOT list them in \`ownedPaths\` for that reason alone. A subtask whose main purpose is such a file must still own it.`
  ]
}

function subtaskSizingRules(): string[] {
  return [
    '1. A subtask is a coherent, independently verifiable slice of work that fills one focused agent session, including its tests.',
    '2. Split only for a concrete reason: real parallelism, a risky or security-sensitive boundary, or a contract that several later subtasks need.',
    '3. Merge tiny subtasks. Merge sequential subtasks whose output has only one consumer, unless rule 2 gives a reason to keep them apart.',
    '4. One subtask may own several related files. Avoiding path overlap is not a reason to split by file.',
    '5. Reference Master Plan sections by exact heading instead of repeating them. Keep the subtask-specific detail a builder needs: files, contracts, edge cases and acceptance criteria.',
    '6. Never drop or thin Master Plan scope to meet the target. Every deliverable must belong to a subtask.',
    '',
    'Always return `sizeJustification`. Use an empty string when the graph is within the target. Above it, explain why in one to three sentences.',
    'Always return `manualWork`: a list of `{ "path", "instructions" }` for changes that a human has to make by hand. Use an empty array when there is nothing to list.',
    '',
    'Build time and limits:',
    '- Give each subtask short, targeted `verifyCommands` (the typecheck and the tests of its own files), not the full test suite.',
    '- Keep the longest dependency chain short. Add to `dependsOn[]` only what a subtask really needs, so that independent work runs in parallel.',
    `- Files matching these patterns cannot be built locally: ${AGENT_SETTINGS_GLOBS.map((g) => `\`${g}\``).join(', ')}. Put each needed change to them into \`manualWork\`, not into a subtask, and do not list them in \`ownedPaths\`.`
  ]
}

/** Enough for the remarks of a few review passes. */
const PLAN_REVIEW_NOTES_LIMIT = 12_000

function planReviewNotesSection(notes: string[] | undefined): string[] {
  if (!notes || notes.length === 0) return []
  return [
    '',
    'Reviewers of the approved plan left the remarks below. Use them to write better subtask specs. They must not extend the scope: add no work that the Master Plan does not ask for.',
    fenceUntrusted('Plan review notes', notes.map((n) => `- ${n}`).join('\n'), {
      maxChars: PLAN_REVIEW_NOTES_LIMIT
    })
  ]
}

export function buildSplitTaskGraphPrompt(params: {
  slug: string
  tasksDir: string
  /** `implementation.integration.hotFiles`, when implementation is enabled. */
  hotFiles?: string[]
  /** `planning.synthesis.targetSubtasks`. */
  targetSubtasks?: TargetSubtasks
  /** Non-blocking remarks of the reviews of the approved plan. */
  planReviewNotes?: string[]
}): string {
  const target = params.targetSubtasks ?? DEFAULT_TARGET_SUBTASKS
  const taskRel = `${params.tasksDir}/${params.slug}`
  return [
    `Decompose the APPROVED Master Plan \`${taskRel}/02-master-plan.md\` (alongside \`${taskRel}/data/02-decisions.json\` and \`${taskRel}/data/00-context.json\`) into an acyclic execution Subtask DAG (\`03-task-graph.json\`).`,
    '',
    `Subtask sizing: Aim for ${target.min}–${target.max} subtasks. This is a soft target. Small plans may use fewer, including one subtask.`,
    ...subtaskSizingRules(),
    '',
    'Graph rules:',
    '- Use Wave `0` only for contracts (interfaces, schemas) that several later subtasks share, with `wave: 0, isSharedContractWave0: true`. Every later subtask will depend on them.',
    '- If there are no such contracts, start at `wave: 1` with `isSharedContractWave0: false`. Do not put ordinary subtasks in Wave `0`.',
    '- Every subtask MUST declare explicit `id` (`T01`, `T02`, ...: a `T` and at least two digits), `slug`, `title`, `wave`, `dependsOn[]`, non-empty `ownedPaths[]` (exact repo file/dir globs it touches), non-empty `verifyCommands[]`, and detailed implementation `specMarkdown`.',
    '- Avoid overlapping `ownedPaths` across subtasks in the same wave (any overlap will be automatically serialized by the engine).',
    ...hotFilesRule(params.hotFiles),
    ...planReviewNotesSection(params.planReviewNotes),
    'Return valid JSON matching the requested JSON Schema.'
  ].join('\n')
}

/** Split prompt for a revised plan once some subtasks have landed. */
export function buildAmendSplitPrompt(params: {
  slug: string
  tasksDir: string
  currentGraph: Pick<TaskGraphArtifact, 'subtasks' | 'sizing'>
  landedSubtaskIds: string[]
  hotFiles?: string[]
  /** `planning.synthesis.targetSubtasks`. */
  targetSubtasks?: TargetSubtasks
  /** Exact rejection message of the previous attempt. */
  retryError?: string
  /** Non-blocking remarks of the reviews of the approved plan. */
  planReviewNotes?: string[]
}): string {
  const taskRel = `${params.tasksDir}/${params.slug}`
  const target = params.targetSubtasks ?? DEFAULT_TARGET_SUBTASKS
  const priorJustification = params.currentGraph.sizing?.justification?.trim()
  const landed = new Set(params.landedSubtaskIds)
  const idList = (ids: string[]): string => ids.map((id) => `\`${id}\``).join(', ') || '(none)'
  const unlandedIds = params.currentGraph.subtasks.map((t) => t.id).filter((id) => !landed.has(id))

  return [
    `The Master Plan \`${taskRel}/02-master-plan.md\` was revised and approved again after part of its Subtask DAG was already built. Amend the DAG to match the revised plan. Also read \`${taskRel}/data/02-decisions.json\` and inspect the repository, which already contains the landed work.`,
    '',
    `Landed subtasks (frozen): ${idList(params.landedSubtaskIds)}`,
    `Unlanded subtasks (classify each one): ${idList(unlandedIds)}`,
    '',
    '- Return ONLY the differences: `changed` (full nodes for unlanded subtasks that must differ, keeping their IDs), `added` (full nodes for new subtasks), `removedIds` (unlanded subtasks no longer needed) and `unchangedIds` (unlanded subtasks that stay exactly as they are).',
    '- Every unlanded subtask ID must appear exactly once, in `changed`, `removedIds` or `unchangedIds`. Prefer `unchangedIds`: do not reword a subtask whose work is the same.',
    '- NEVER put a landed subtask in `changed`, `added` or `removedIds`, and never reuse any existing ID for a new subtask.',
    '- If the revised plan alters work that already landed, add a follow-up subtask that edits the landed code. It may own the same paths as the landed subtask and should list it in `dependsOn[]`.',
    '- Give new subtasks a `wave` after the last landed wave. A new shared contract goes in the first new wave, not in Wave `0`.',
    '- Do not remove a subtask that a remaining subtask still depends on.',
    '- Every node needs `id`, `slug`, `title`, `wave`, `isSharedContractWave0`, `dependsOn[]`, non-empty `ownedPaths[]`, non-empty `verifyCommands[]` and a detailed `specMarkdown`.',
    ...hotFilesRule(params.hotFiles),
    '',
    `Subtask sizing: the soft target is ${target.min}–${target.max} subtasks. The target and \`sizeJustification\` refer to the whole resulting graph, including landed subtasks.`,
    'Apply these rules to `added` and `changed` subtasks only. Do NOT merge, remove or reword existing unlanded subtasks to reduce the count.',
    ...subtaskSizingRules(),
    ...(priorJustification
      ? [
          '',
          'The current graph has a saved size justification. If the resulting graph is above the target, return it if it still holds, or update it.',
          fenceUntrusted('Earlier size justification', priorJustification)
        ]
      : []),
    ...planReviewNotesSection(params.planReviewNotes),
    '',
    // Not truncated: a decomposer cannot classify nodes it cannot see.
    fenceUntrusted('Current task graph', JSON.stringify(params.currentGraph.subtasks, null, 2), {
      info: 'json',
      maxChars: Infinity
    }),
    ...(params.retryError
      ? ['', 'Your previous answer was rejected. Fix exactly this:', fenceUntrusted('Rejection', params.retryError)]
      : []),
    '',
    'Return valid JSON matching the requested JSON Schema.'
  ].join('\n')
}
