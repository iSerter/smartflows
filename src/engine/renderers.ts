import type {
  ClarificationsArtifact,
  DecisionsArtifact,
  HumanNote,
  LedgerArtifact,
  MasterReviewArtifact,
  NotesArtifact,
  SuggestionReviewArtifact,
  TaskGraphArtifact,
  TaskManifest
} from '../schemas/artifacts'
import { pad2 } from './utils'

export function renderNotesMarkdown(notes: NotesArtifact): string {
  const lines: string[] = [
    '# Human Notes & Revision Directives',
    ''
  ]
  if (notes.notes.length === 0) {
    lines.push('_No human notes recorded yet._', '')
    return lines.join('\n')
  }

  for (const note of notes.notes) {
    const scopeTag =
      note.scope === 'scoped' && note.targetIds.length > 0
        ? ` _(scoped to ${note.targetIds.join(', ')})_`
        : ''
    lines.push(`## ${note.id} — ${note.createdAt} (${note.author})${scopeTag}`, '')
    lines.push(note.text.trim(), '')
  }
  return lines.join('\n')
}

/**
 * Renders `notes-for-run.md` containing ONLY the human notes explicitly scoped
 * to a blind or targeted invocation (§3.2 item 3 — prevents leaking notes that
 * reference earlier sibling suggestions into `--blind` runs).
 */
export function renderScopedNotesForRunMarkdown(
  allNotes: HumanNote[],
  allowedNoteIds: string[]
): string {
  const allowed = new Set(allowedNoteIds)
  const selected = allNotes.filter((n) => allowed.has(n.id))
  if (selected.length === 0) return ''

  const lines: string[] = [
    '# Scoped Human Directives for This Run',
    ''
  ]
  for (const note of selected) {
    lines.push(`## ${note.id} (${note.createdAt})`, '', note.text.trim(), '')
  }
  return lines.join('\n')
}

export function renderClarificationsMarkdown(clar: ClarificationsArtifact): string {
  const lines: string[] = [
    '# Task Clarifications',
    '',
    `- **Generated At:** ${clar.generatedAt}`,
    `- **Clarifier Agent:** \`${clar.agentId}\``,
    `- **Brief SHA-256:** \`${clar.briefSha256.slice(0, 12)}\``,
    ''
  ]
  if (clar.questions.length === 0) {
    lines.push('No product/UX/scope ambiguities required human clarification.', '')
    return lines.join('\n')
  }

  for (const q of clar.questions) {
    lines.push(`## ${q.id}: ${q.question}`, '')
    lines.push(`- **Why code cannot answer:** ${q.whyCodeCannotAnswer}`)
    lines.push(`- **Default:** ${q.defaultOption}`)
    lines.push('- **Options:**')
    for (const opt of q.options) {
      lines.push(`  - ${opt}`)
    }
    lines.push(
      `- **Answer:** ${q.answer ? `**${q.answer}** _(answered at ${q.answeredAt ?? 'unknown'})_` : '_Pending human answer_'}`
    )
    lines.push('')
  }
  return lines.join('\n')
}

export function renderSuggestionReviewMarkdown(rev: SuggestionReviewArtifact): string {
  const lines: string[] = [
    `# Cross-Review \`${rev.id}\` of Plan Suggestion \`${rev.targetSuggestionId}\``,
    '',
    `- **Reviewer:** \`${rev.reviewerAgentId}\` (\`${rev.reportedModel ?? rev.configuredModel}\`, family: \`${rev.family}\`, source: \`${rev.modelSource}\`)`,
    `- **Rubric:** \`${rev.rubric}\``,
    `- **Target SHA-256:** \`${rev.targetSha256.slice(0, 12)}\``,
    ...(rev.siblingSuggestionIds.length > 0
      ? [`- **Sibling Plans Compared:** ${rev.siblingSuggestionIds.map((s) => `\`${s}\``).join(', ')}`]
      : []),
    ...(rev.sameFamilyWarning
      ? ['- **Warning:** `sameFamilyWarning: true` (assigned as same-family different-harness peer under `all-peers`).']
      : []),
    '',
    '## Executive Summary',
    '',
    rev.summary.trim(),
    '',
    '## Findings',
    ''
  ]

  if (rev.findings.length === 0) {
    lines.push('_No findings reported._', '')
  } else {
    for (const f of rev.findings) {
      const anchorLabel =
        f.anchor.kind === 'plan_section'
          ? `${f.anchor.targetId}${f.anchor.heading ? ` → ${f.anchor.heading}` : ''}`
          : `${f.anchor.file}${f.anchor.startLine ? `:${f.anchor.startLine}` : ''}`
      lines.push(`### \`${f.id}\` [${f.severity}] ${f.title}`)
      lines.push(`- **Category:** \`${f.category}\` · **Anchor:** \`${anchorLabel}\``)
      if (f.reopensFindingId) {
        lines.push(`- **Reopens:** \`${f.reopensFindingId}\``)
      }
      lines.push(`- **Evidence:** ${f.evidence}`)
      lines.push(`- **Suggested Fix:** ${f.suggestedFix}`, '')
    }
  }

  lines.push('## Must-Adopt Ideas', '')
  if (rev.mustAdoptIdeas.length === 0) {
    lines.push('_None._', '')
  } else {
    for (const idea of rev.mustAdoptIdeas) {
      lines.push(
        `- **\`${idea.id}\` (${idea.sourceSuggestionId}) — ${idea.title}:** ${idea.rationale}`
      )
    }
    lines.push('')
  }

  lines.push('## Codebase & CLI Fact-Checks', '')
  if (rev.factChecks.length === 0) {
    lines.push('_None._', '')
  } else {
    lines.push('| Claim | Verdict | Evidence |', '|---|---|---|')
    for (const fc of rev.factChecks) {
      lines.push(
        `| ${escapeTableCell(fc.claim)} | **${fc.verdict}** | ${escapeTableCell(fc.evidence)} |`
      )
    }
    lines.push('')
  }

  lines.push('## Incompatible Design Forks', '')
  if (rev.designForks.length === 0) {
    lines.push('_None._', '')
  } else {
    for (const fork of rev.designForks) {
      lines.push(`### ${fork.topic}`)
      for (const pos of fork.competingPositions) {
        lines.push(`- **\`${pos.suggestionId}\`:** ${pos.approach}`)
      }
      lines.push(`- **Recommendation:** ${fork.recommendation}`, '')
    }
  }

  return lines.join('\n')
}

export function renderLedgerMarkdown(
  ledger: LedgerArtifact,
  decisions: DecisionsArtifact
): string {
  const lines: string[] = [
    '# Adoption & Resolution Ledger + Architectural Decisions (`02-master-plan.md`)',
    '',
    `- **Updated At:** ${ledger.updatedAt}`,
    `- **Target Master Plan SHA-256:** \`${ledger.targetMasterSha256.slice(0, 12)}\``,
    `- **Total Tracked Entries:** ${ledger.entries.length}`,
    '',
    '## 1. Adoption & Resolution Ledger',
    ''
  ]

  if (ledger.entries.length === 0) {
    lines.push('_No required findings or must-adopt items were active._', '')
  } else {
    lines.push(
      '| ID | Source | Kind | Resolution | Target Heading / Note | Summary or Rationale |',
      '|---|---|---|---|---|---|'
    )
    for (const e of ledger.entries) {
      const target =
        e.resolution === 'adopted'
          ? `\`${e.targetHeading ?? ''}\``
          : e.resolution === 'superseded_by_human_note'
            ? `\`${e.noteId ?? ''}\``
            : '—'
      const detail =
        e.resolution === 'adopted'
          ? (e.summaryOfChange ?? '')
          : (e.rationale ?? e.summaryOfChange ?? '')
      lines.push(
        `| **${escapeTableCell(e.findingId)}** | \`${escapeTableCell(e.sourceId)}\` | \`${e.kind}\` | **${e.resolution}** | ${escapeTableCell(target)} | ${escapeTableCell(detail)} |`
      )
    }
    lines.push('')
  }

  lines.push('## 2. Key Architectural Decisions & Rejected Alternatives', '')
  if (decisions.decisions.length === 0) {
    lines.push('_No architectural decisions recorded._', '')
  } else {
    lines.push(
      '| ID | Topic | Chosen Design | Rejected Alternatives | Rationale | Sources |',
      '|---|---|---|---|---|---|'
    )
    for (const d of decisions.decisions) {
      lines.push(
        `| **${escapeTableCell(d.id)}** | ${escapeTableCell(d.topic)} | ${escapeTableCell(d.chosenDesign)} | ${escapeTableCell(d.rejectedAlternatives.join('; ') || '—')} | ${escapeTableCell(d.rationale)} | ${escapeTableCell(d.sourceIds.join(', ') || '—')} |`
      )
    }
    lines.push('')
  }

  return lines.join('\n')
}

export function renderDecisionSummaryMarkdown(
  decisions: DecisionsArtifact,
  ledger: LedgerArtifact,
  manifest: TaskManifest
): string {
  const adoptedCount = ledger.entries.filter((e) => e.resolution === 'adopted').length
  const rejectedCount = ledger.entries.filter((e) => e.resolution === 'rejected').length
  const noteCount = ledger.entries.filter((e) => e.resolution === 'superseded_by_human_note').length

  const lines: string[] = [
    `# Decision Summary: \`${manifest.slug}\` (Revision v${manifest.masterPlan?.revision ?? 1})`,
    '',
    `- **Updated At:** ${decisions.updatedAt}`,
    `- **Master Plan:** \`02-master-plan.md\` (\`${decisions.targetMasterSha256.slice(0, 12)}\`)`,
    `- **Lineage:** ${manifest.suggestions.filter((s) => s.status === 'active').length} active suggestion(s), ${manifest.suggestionReviews.length} cross-review(s), ${manifest.masterReviews.length} master review(s)`,
    `- **Ledger Accounting:** ${adoptedCount} adopted · ${rejectedCount} rejected · ${noteCount} superseded by human note`,
    '',
    '## Executive Digest',
    '',
    decisions.executiveSummary.trim(),
    '',
    '## Core Decisions',
    ''
  ]

  for (const d of decisions.decisions) {
    const src = d.sourceIds.length > 0 ? ` _([${d.sourceIds.join(', ')}])_` : ''
    lines.push(`- **${d.id} — ${d.topic}:** ${d.chosenDesign} — ${d.rationale}${src}`)
  }
  lines.push('')
  return lines.join('\n')
}

export function renderMasterReviewMarkdown(rev: MasterReviewArtifact): string {
  const verdict = rev.approved ? 'APPROVED' : 'CHANGES_REQUIRED'
  const lines: string[] = [
    `# Master Plan Review \`${rev.id}\` — ${verdict}`,
    '',
    `- **Pass ID:** \`${rev.passId ?? 'ad-hoc'}\` · **Rubric:** \`${rev.rubric}\``,
    `- **Reviewer:** \`${rev.reviewerAgentId}\` (\`${rev.reportedModel ?? rev.configuredModel}\`, family: \`${rev.family}\`)`,
    `- **Target Master SHA-256:** \`${rev.targetSha256.slice(0, 12)}\``,
    '',
    '## Summary',
    '',
    rev.summary.trim(),
    '',
    '## Rubric Checks',
    ''
  ]

  if (rev.rubricChecks.length === 0) {
    lines.push('_No rubric check items emitted._', '')
  } else {
    lines.push('| Criterion | Passed | Notes |', '|---|---|---|')
    for (const rc of rev.rubricChecks) {
      lines.push(
        `| ${escapeTableCell(rc.criterion)} | ${rc.passed ? 'PASS' : 'FAIL'} | ${escapeTableCell(rc.notes)} |`
      )
    }
    lines.push('')
  }

  lines.push('## Adoption Spot-Checks', '')
  if (rev.spotChecks.length === 0) {
    lines.push('_No spot-checks recorded._', '')
  } else {
    lines.push('| Finding ID | Target Heading | Verified in Substance | Notes |', '|---|---|---|---|')
    for (const sc of rev.spotChecks) {
      lines.push(
        `| \`${escapeTableCell(sc.findingId)}\` | \`${escapeTableCell(sc.targetHeading)}\` | ${sc.verifiedInSubstance ? 'YES' : 'NO'} | ${escapeTableCell(sc.notes)} |`
      )
    }
    lines.push('')
  }

  lines.push('## Blocking Issues', '')
  if (rev.blockingIssues.length === 0) {
    lines.push('_None._', '')
  } else {
    for (const b of rev.blockingIssues) {
      lines.push(`### \`${b.id}\` [${b.severity}] ${b.title}`)
      lines.push(`- **Category:** \`${b.category}\``)
      lines.push(`- **Evidence:** ${b.evidence}`)
      lines.push(`- **Suggested Fix:** ${b.suggestedFix}`, '')
    }
  }

  if (rev.nonBlockingNotes.length > 0) {
    lines.push('## Non-Blocking Notes', '')
    for (const n of rev.nonBlockingNotes) {
      lines.push(`- ${n}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

export function renderSplitTaskFiles(
  graph: TaskGraphArtifact
): Array<{ relativePath: string; content: string }> {
  const sorted = [...graph.tasks].sort((a, b) => a.wave - b.wave || a.id.localeCompare(b.id))
  return sorted.map((task, idx) => {
    const cleanSlug = task.slug.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase()
    const fileName = `${pad2(idx + 1)}-${cleanSlug}.md`
    const lines: string[] = [
      `# ${task.id}: ${task.title}`,
      '',
      `- **Wave:** ${task.wave}${task.isSharedContractWave0 ? ' _(Wave-0 Shared Contracts)_' : ''}`,
      `- **Depends On:** ${task.dependsOn.length > 0 ? task.dependsOn.map((d) => `\`${d}\``).join(', ') : '_None_'}`,
      `- **Owned Paths:** ${task.ownedPaths.map((p) => `\`${p}\``).join(', ')}`,
      `- **Verification Commands:**`,
      ...task.verifyCommands.map((cmd) => `  - \`${cmd}\``),
      '',
      '---',
      '',
      task.specMarkdown.trim(),
      ''
    ]
    return {
      relativePath: `tasks/${fileName}`,
      content: lines.join('\n')
    }
  })
}

function escapeTableCell(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim()
}
