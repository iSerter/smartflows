import type { Command } from 'commander'
import { loadProjectConfig } from '../engine/configLoader'
import { WorkflowChangeRefusedError } from '../engine/workflowChange'
import type { RawSmartFlowsConfig } from '../schemas/config'
import { resolveWorkflow } from '../schemas/presets'
import type {
  TaskWorkflowWire,
  WorkflowCatalogEntryWire,
  WorkflowChangePreviewWire,
  WorkflowIssueWire,
  WorkflowPassRefWire
} from '../schemas/wireTypes'
import { describeWorkflows } from '../schemas/workflowCatalog'
import { defaultWorkflowName, type WorkflowChoice } from '../schemas/workflowLayers'
import type { CliContext } from './implementCommands'
import {
  delegateSetWorkflowToServer,
  delegateWorkflowPreviewToServer
} from './serverClient'

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const key of keys) {
    const v = obj[key]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(key)}:${stableStringify(v)}`)
  }
  return `{${parts.join(',')}}`
}

/**
 * True when explicitly naming `workflowName` (which happens to be the project's default)
 * yields a different effective config than following the project (because the project has
 * top-level process overrides that named workflows ignore).
 */
export function namedDefaultDiffersFromProject(
  raw: RawSmartFlowsConfig,
  workflowName: string
): boolean {
  if (workflowName !== defaultWorkflowName(raw)) return false
  try {
    const named = resolveWorkflow(raw, workflowName).config
    const following = resolveWorkflow(raw, null).config
    return stableStringify(named) !== stableStringify(following)
  } catch {
    return false
  }
}

export function formatNamedDefaultHint(workflowName: string): string {
  return `Note: Naming '${workflowName}' ignores top-level project process overrides and differs from following the project.`
}

function formatPassList(passes: WorkflowPassRefWire[]): string {
  return passes.map((p) => `${p.id} (${p.rubric})`).join(', ')
}

function formatChoiceLabel(choice: WorkflowChoice, name: string): string {
  return choice === null ? `${name} (follows project)` : `${name} (named)`
}

export function formatWorkflowCatalog(entries: WorkflowCatalogEntryWire[]): string[] {
  const lines: string[] = []
  for (const entry of entries) {
    const tags: string[] = []
    if (entry.kind === 'project-default') {
      tags.push('follows project', `base: ${entry.basePreset}`)
    } else if (entry.kind === 'workflow') {
      tags.push('workflow', `base: ${entry.basePreset}`)
      if (entry.isDefault) tags.push('default')
    } else {
      tags.push('preset')
      if (entry.isDefault) tags.push('default')
    }
    const statusMark = entry.available ? '✔' : '✖'
    const header =
      entry.kind === 'project-default'
        ? `${statusMark} project-default -> ${entry.name} [${tags.join(', ')}]`
        : `${statusMark} ${entry.name} [${tags.join(', ')}]`
    lines.push(header)
    if (entry.description) {
      lines.push(`    ${entry.description}`)
    }
    if (entry.available && entry.summary) {
      const s = entry.summary
      const passes = s.masterReviewPasses.length > 0 ? s.masterReviewPasses.join(', ') : 'none'
      const builds = s.builds ? 'on' : 'off'
      lines.push(
        `    clarify=${s.clarify ? 'on' : 'off'} · planners=[${s.planners.join(', ')}] · reviews=${s.reviewsPerProposal} · passes=[${passes}] · builds=${builds}`
      )
    } else if (!entry.available) {
      lines.push(`    Unavailable: ${entry.unavailableReason ?? 'cannot be resolved'}`)
    }
  }
  return lines
}

export function formatTaskWorkflowStatus(
  slug: string,
  workflow: TaskWorkflowWire,
  issue?: WorkflowIssueWire
): string[] {
  const lines: string[] = [
    `Workflow: ${formatChoiceLabel(workflow.choice, workflow.name)}`
  ]
  if (issue) {
    lines.push(`✖ Workflow issue: ${issue.reason}`)
    lines.push(`  Valid workflows: ${issue.validNames.join(', ')}`)
    if (issue.canChange) {
      lines.push(
        `  Fix: run 'smartflows workflow ${slug} <name>' or 'smartflows workflow ${slug} --follow-project', or restore '${issue.name}' in smartflows.json.`
      )
    } else {
      lines.push(
        `  Fix: implementation has started, so restore '${issue.name}' in smartflows.json.`
      )
    }
  }
  return lines
}

export function formatWorkflowChangePreview(preview: WorkflowChangePreviewWire): string[] {
  const lines: string[] = [
    `Workflow change preview:`,
    `  From: ${formatChoiceLabel(preview.from.choice, preview.from.name)} [${preview.from.badge}]`,
    `  To:   ${formatChoiceLabel(preview.to.choice, preview.to.name)} [${preview.to.badge}]`
  ]
  if (preview.from.nextRunStep !== preview.to.nextRunStep) {
    lines.push(`  Next step: ${preview.from.nextRunStep} -> ${preview.to.nextRunStep}`)
  }
  if (
    preview.from.canSplit !== preview.to.canSplit ||
    preview.from.canImplement !== preview.to.canImplement
  ) {
    lines.push(
      `  Capabilities: canSplit=${preview.from.canSplit}->${preview.to.canSplit}, canImplement=${preview.from.canImplement}->${preview.to.canImplement}`
    )
  }
  if (preview.passesBecomingOpen.length > 0) {
    lines.push(`  Passes becoming open: ${formatPassList(preview.passesBecomingOpen)}`)
  }
  if (preview.passesStayingVerified.length > 0) {
    lines.push(`  Passes staying verified: ${formatPassList(preview.passesStayingVerified)}`)
  }
  if (preview.passesDisappearing.length > 0) {
    lines.push(`  Passes removed: ${formatPassList(preview.passesDisappearing)}`)
  }
  if (preview.approvalWithdrawn) {
    lines.push(`  ⚠ Existing plan approval will be withdrawn.`)
  }
  for (const note of preview.notes) {
    lines.push(`  Note: ${note}`)
  }
  return lines
}

export function registerWorkflowCommands(program: Command, ctx: CliContext): void {
  program
    .command('workflows')
    .description('List available workflows (project default, project workflows, and built-in presets)')
    .option('--json', 'Emit JSON', false)
    .action(async (opts: { json?: boolean }) => {
      const repoRoot = ctx.repoRoot()
      const { raw } = loadProjectConfig(repoRoot)
      const catalog = describeWorkflows(raw)
      if (opts.json) {
        ctx.out(JSON.stringify(catalog, null, 2))
        return
      }
      for (const line of formatWorkflowCatalog(catalog)) {
        ctx.out(line)
      }
    })

  program
    .command('workflow <slug> [name]')
    .description('Show or change the workflow of a task')
    .option('--follow-project', 'Switch the task to follow the project default workflow', false)
    .option('-y, --yes', 'Confirm workflow change without prompting', false)
    .option('--json', 'Emit JSON when showing a task workflow', false)
    .action(
      async (
        slug: string,
        name: string | undefined,
        opts: { followProject?: boolean; yes?: boolean; json?: boolean }
      ) => {
        if (name !== undefined && opts.followProject) {
          throw new Error('Use either a workflow name or --follow-project, not both.')
        }

        const repoRoot = ctx.repoRoot()
        const engine = ctx.createEngine(repoRoot)

        // Inspect mode
        if (name === undefined && !opts.followProject) {
          const { workflow, issue } = await engine.getTaskConfig(slug)
          if (opts.json) {
            ctx.out(JSON.stringify(workflow, null, 2))
            return
          }
          for (const line of formatTaskWorkflowStatus(slug, workflow, issue)) {
            ctx.out(line)
          }
          if (!issue && workflow.choice !== null) {
            const { raw } = loadProjectConfig(repoRoot)
            if (namedDefaultDiffersFromProject(raw, workflow.choice)) {
              ctx.out(`  ${formatNamedDefaultHint(workflow.choice)}`)
            }
          }
          return
        }

        // Change mode
        const targetChoice: WorkflowChoice = opts.followProject ? null : name!
        const projectConfig = engine.getProjectConfig()

        const fetchPreview = async (): Promise<{
          preview: WorkflowChangePreviewWire
          viaServer: boolean
        }> => {
          if (!ctx.direct()) {
            const delegated = await delegateWorkflowPreviewToServer({
              config: projectConfig,
              repoRoot,
              slug,
              workflow: targetChoice
            })
            if (delegated.delegated) {
              return { preview: delegated.preview, viaServer: true }
            }
          }
          const preview = await engine.previewTaskWorkflow(slug, targetChoice)
          return { preview, viaServer: false }
        }

        const { preview, viaServer } = await fetchPreview()
        for (const line of formatWorkflowChangePreview(preview)) {
          ctx.out(line)
        }

        if (!opts.yes) {
          const agreed = await ctx.ask('Apply this workflow change?')
          if (agreed === null) {
            throw new Error(
              'Changing a task workflow requires confirmation. Pass --yes to confirm in non-interactive mode.'
            )
          }
          if (!agreed) {
            throw new Error('Aborted by user.')
          }
        }

        try {
          let nextBadge: string
          if (viaServer && !ctx.direct()) {
            const applied = await delegateSetWorkflowToServer({
              config: projectConfig,
              repoRoot,
              slug,
              workflow: targetChoice,
              token: preview.token
            })
            if (applied.delegated) {
              nextBadge = applied.state.badge
            } else {
              const state = await engine.setTaskWorkflow({
                slug,
                workflow: targetChoice,
                token: preview.token
              })
              nextBadge = state.badge
            }
          } else {
            const state = await engine.setTaskWorkflow({
              slug,
              workflow: targetChoice,
              token: preview.token
            })
            nextBadge = state.badge
          }

          const targetLabel = formatChoiceLabel(targetChoice, preview.to.name)
          ctx.out(`Updated workflow for '${slug}' to ${targetLabel} [${nextBadge}].`)
        } catch (err) {
          if (
            err instanceof WorkflowChangeRefusedError &&
            err.code === 'WORKFLOW_CHANGE_STALE_TOKEN'
          ) {
            ctx.warn(
              'Workflow change was not applied because the task or configuration changed. Updated effects:'
            )
            const fresh = await fetchPreview()
            for (const line of formatWorkflowChangePreview(fresh.preview)) {
              ctx.out(line)
            }
            ctx.setExitCode(1)
            return
          }
          throw err
        }
      }
    )
}
