import type {
  ImplementationPauseWire,
  ImplementationStateWire,
  PassBadgeWire
} from '../../schemas/wireTypes'

/** Record text comes from agents, so none of it may become markup, links or new lines. */
function text(value: string): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .trim()
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]|~]/g, '\\$&')
}

function code(value: string): string {
  const clean = value.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replaceAll('`', "'")
  return `\`${clean.replaceAll('|', '\\|')}\``
}

function passes(badges: PassBadgeWire[]): string {
  if (badges.length === 0) return '—'
  return badges
    .map((b) => {
      const open = b.openFindingCount > 0 ? `, ${b.openFindingCount} open` : ''
      const family = b.sameFamilyWarning ? ', same family' : ''
      return `${text(b.passId)}: ${b.status}${open}${family}`
    })
    .join('; ')
}

function pauseLine(pause: ImplementationPauseWire): string {
  const scope = pause.scopeId ? ` (${code(pause.scopeId)})` : ''
  const evidence =
    pause.evidencePaths.length > 0
      ? ` Evidence: ${pause.evidencePaths.map((p) => code(p)).join(', ')}`
      : ''
  return `${code(pause.reason)}${scope}: ${text(pause.message)}${evidence}`
}

function overallStatus(state: ImplementationStateWire): string {
  if (state.running) return 'Running'
  if (state.readyToMerge) return 'Ready to merge'
  if (state.openEscalations.length > 0) return 'Plan invalidated'
  if (state.pause) return 'Paused'
  return state.started ? 'In progress' : 'Not started'
}

/** What a human should know before merging: open findings, manual work, a stopped clean-up. */
function readySections(state: ImplementationStateWire): string[] {
  const lines: string[] = []
  if (state.cleanup) {
    lines.push('## Clean-up stopped', '', pauseLine(state.cleanup), '')
  }
  if (state.minorFindings?.length) {
    lines.push('## Open findings', '')
    for (const f of state.minorFindings) {
      const at = `${f.file}${f.startLine ? `:${f.startLine}` : ''}`
      const fixed = f.maybeFixed ? ' (may already be fixed)' : ''
      lines.push(`- ${code(f.id)} ${f.severity} in ${code(at)}: ${text(f.title)}${fixed}`)
    }
    lines.push('')
  }
  if (state.manualWork?.length) {
    lines.push('## To be done by hand', '')
    lines.push(...state.manualWork.map((w) => `- ${code(w.path)}: ${text(w.instructions)}`), '')
  }
  return lines
}

/**
 * `04-implementation.md`. Contains no timestamp, so equal state renders equal bytes. Nor does
 * it name the branch tip: for GitHub tasks the file is committed to that very branch, so it
 * would be out of date at once and leave the worktree dirty.
 */
export function renderImplementationMarkdown(state: ImplementationStateWire): string {
  const lines: string[] = [
    '# Implementation',
    '',
    `- **Status:** ${overallStatus(state)}`,
    `- **Landed:** ${state.landedSubtaskIds.length} of ${state.subtasks.length} subtasks`
  ]
  if (state.currentWave !== null) lines.push(`- **Current wave:** ${state.currentWave}`)
  if (state.branch) lines.push(`- **Branch:** ${code(state.branch)}`)
  if (state.baseSha) lines.push(`- **Base:** ${code(state.baseSha)}`)
  if (state.backend) lines.push(`- **Sandbox:** ${code(state.backend)}`)
  if (state.latestRunId) lines.push(`- **Latest run:** ${code(state.latestRunId)}`)
  if (state.pause) lines.push(`- **Paused:** ${pauseLine(state.pause)}`)
  if (state.subtasks.some((t) => t.unsandboxed)) {
    lines.push('- Some work ran on this machine, without a sandbox.')
  }
  lines.push('')

  for (const escalation of state.openEscalations) {
    lines.push(
      `## Escalation ${code(escalation.id)} (${code(escalation.scopeId)})`,
      '',
      `- **Evidence:** ${text(escalation.evidence)}`,
      `- **Proposed plan change:** ${text(escalation.proposedPlanDelta)}`
    )
    if (escalation.affectedHeadings.length > 0) {
      const headings = escalation.affectedHeadings.map(
        (h) => `${text(h.heading)}${h.resolved ? '' : ' (not found in the plan)'}`
      )
      lines.push(`- **Affected headings:** ${headings.join('; ')}`)
    }
    if (escalation.findingIds.length > 0) {
      lines.push(`- **Findings:** ${escalation.findingIds.map((f) => code(f)).join(', ')}`)
    }
    lines.push('')
  }

  for (const wave of state.waves) {
    lines.push(
      `## Wave ${wave.wave}: ${wave.status}`,
      '',
      `Wave checks: ${wave.checks}. Integration reviews: ${passes(wave.passes)}.`,
      '',
      '| Subtask | Title | Status | Builder | Audit | Checks | Reviews | Commit |',
      '|---|---|---|---|---|---|---|---|'
    )
    for (const subtask of state.subtasks.filter((t) => t.wave === wave.wave)) {
      const cells = [
        code(subtask.subtaskId),
        text(subtask.title),
        `${subtask.status}${subtask.unsandboxed ? ' (built on this machine)' : ''}`,
        subtask.builderAgentId ? code(subtask.builderAgentId) : '—',
        subtask.audit,
        subtask.checks,
        passes(subtask.passes),
        subtask.landedCommitSha ? code(subtask.landedCommitSha.slice(0, 12)) : '—'
      ]
      lines.push(`| ${cells.join(' | ')} |`)
    }
    lines.push('')
    for (const subtask of state.subtasks.filter((t) => t.wave === wave.wave)) {
      if (subtask.unacknowledgedProtectedPaths.length === 0) continue
      const paths = subtask.unacknowledgedProtectedPaths.map((p) => code(p)).join(', ')
      lines.push(`${code(subtask.subtaskId)} needs acknowledgement for: ${paths}`, '')
    }
  }

  if (state.readyToMerge) lines.push(...readySections(state))

  if (state.warnings.length > 0) {
    lines.push('## Warnings', '', ...state.warnings.map((w) => `- ${text(w)}`), '')
  }
  return lines.join('\n')
}
