#!/usr/bin/env node
import { spawn, type ChildProcess, type StdioOptions } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline/promises'
import { Command } from 'commander'
import { version } from '../buildInfo'
import { isClarifyAnsweredForCurrentBrief } from '../engine/clarifyGate'
import {
  ensureDefaultConfigOnDisk,
  loadProjectConfig,
  previewBatchCost,
  type BatchCostPreview
} from '../engine/configLoader'
import { SmartFlowsEngine, type SmartFlowsLiveEvent } from '../engine/workflows'
import type { TaskGraphArtifact } from '../schemas/artifacts'
import type { PresetName } from '../schemas/config'
import { describeSubtaskSizing, formatSubtaskSizingNotice } from '../schemas/subtaskSizing'
import { choiceFromLegacyPreset, type WorkflowChoice } from '../schemas/workflowLayers'
import { startSmartFlowsServer } from '../server/app'
import {
  createCliContext,
  describeImplementation,
  describeSplit,
  describeSandbox,
  registerImplementCommands,
  runAction,
  shellQuote,
  type CliContext
} from './implementCommands'
import { detachAndWait, hasRegisteredRun } from './detach'
import { runGlobalInstall, runProjectInit } from './installer'
import { registerSandboxCommands } from './sandboxCommands'
import { delegateActionToServer, probeLocalServer } from './serverClient'
import { renderSystemdUnit } from './systemdUnit'
import { runTriggerCommand } from './trigger'
import { waitForTask } from './waitForTask'
import {
  formatNamedDefaultHint,
  formatTaskWorkflowStatus,
  registerWorkflowCommands
} from './workflowCommands'
import { namedDefaultDiffersFromProject } from '../schemas/workflowCatalog'

function parseAgentList(raw?: string): string[] | undefined {
  if (!raw) return undefined
  const items = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return items.length > 0 ? items : undefined
}

function parseReviewsPerPlan(raw?: string): number | 'all-peers' | undefined {
  if (raw === undefined) return undefined
  if (raw === 'all-peers') return 'all-peers'
  const n = parseInt(raw, 10)
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid --reviews-per-plan '${raw}' (expected integer >= 0 or 'all-peers')`)
  }
  return n
}

function printLiveEvent(ev: SmartFlowsLiveEvent): void {
  if (ev.type === 'agent-run-started') {
    console.error(`  ▶ [${ev.agentId}] started (${ev.provider}:${ev.model}) — ${ev.command}`)
  } else if (ev.type === 'agent-cli-event') {
    if (ev.event.kind === 'tool-call') {
      console.error(`    ↳ [${ev.agentId}] tool: ${ev.event.tool}`)
    } else if (ev.event.kind === 'error') {
      console.error(`    ✖ [${ev.agentId}] ${ev.event.code}: ${ev.event.message}`)
    }
  } else if (ev.type === 'agent-run-finished') {
    const secs = (ev.durationMs / 1000).toFixed(1)
    const tok =
      ev.tokensIn || ev.tokensOut
        ? ` (in: ${ev.tokensIn ?? 0}, out: ${ev.tokensOut ?? 0})`
        : ''
    console.error(
      `  ${ev.ok ? '✔' : '✖'} [${ev.agentId}] finished in ${secs}s${tok}${ev.errorMessage ? ` — ${ev.errorMessage}` : ''}`
    )
  }
}

/** The sizing notice is left out within target, or when an older server returns no target. */
function printSubtaskSizing(
  graph: Pick<TaskGraphArtifact, 'subtasks' | 'sizing' | 'manualWork'> | undefined,
  slug: string,
  stream: NodeJS.WritableStream
): void {
  if (!graph) return
  const notice = describeSubtaskSizing(graph)
  const lines = [...describeSplit(graph), ...(notice ? formatSubtaskSizingNotice(notice, slug) : [])]
  if (lines.length > 0) stream.write(`${lines.join('\n')}\n`)
}

async function confirmBatchIfRequired(
  preview: BatchCostPreview,
  autoYes = false
): Promise<void> {
  const breakdown = Object.entries(preview.byAgent)
    .map(([a, n]) => `${a}×${n}`)
    .join(', ')
  console.error(
    `Batch preview (${preview.action}): ${preview.totalPlannedRuns} planned CLI run(s) [${breakdown}]`
  )
  for (const n of preview.notes) {
    console.error(`  Note: ${n}`)
  }
  if (!preview.requiresConfirmation || autoYes) return

  if (!process.stdin.isTTY) {
    throw new Error(
      `Planned batch (${preview.totalPlannedRuns} runs) exceeds safety.confirmBatchAboveRuns (${preview.confirmThreshold}). Pass --yes to confirm in non-interactive mode.`
    )
  }

  const agreed = await askYesNo(
    `Planned runs (${preview.totalPlannedRuns}) exceed threshold (${preview.confirmThreshold}). Proceed?`
  )
  if (!agreed) throw new Error('Aborted by user.')
}

/** Null without a terminal. Ctrl-C and Ctrl-D end the command. */
async function askYesNo(question: string): Promise<boolean | null> {
  if (!process.stdin.isTTY) return null
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr })
  // Ctrl-C or Ctrl-D closes the prompt. Without this the process would end with exit code 0.
  const closed = new AbortController()
  rl.once('close', () => closed.abort())
  try {
    const answer = await rl.question(`${question} [y/N] `, { signal: closed.signal })
    return /^y(?:es)?$/i.test(answer.trim())
  } catch (err) {
    throw closed.signal.aborted ? new Error('Aborted by user.') : err
  } finally {
    rl.close()
  }
}

/** Runs this command line again in the background. The caller has to confirm it first. */
function spawnDetached(logFile?: string): ChildProcess {
  const rawArgs = process.argv.slice(2)
  const filtered = rawArgs.filter((a) => a !== '--detach')
  if (!filtered.includes('--yes') && !filtered.includes('-y')) {
    filtered.push('--yes')
  }
  if (!filtered.includes('--direct')) {
    filtered.push('--direct')
  }

  const scriptArg = process.argv[1]!
  const execArgs = scriptArg.endsWith('.ts')
    ? ['--import', 'tsx', scriptArg, ...filtered]
    : [scriptArg, ...filtered]

  const logFd = logFile === undefined ? undefined : fs.openSync(logFile, 'a', 0o600)
  const stdio: StdioOptions = logFd === undefined ? 'ignore' : ['ignore', logFd, logFd]
  const child = spawn(process.execPath, execArgs, {
    cwd: process.cwd(),
    detached: true,
    stdio,
    env: process.env
  })
  if (logFd !== undefined) fs.closeSync(logFd)
  child.unref()
  return child
}

export async function runCli(
  argv = process.argv,
  /** For tests, which must not start a real background process. */
  overrides: Partial<Pick<CliContext, 'spawnDetached' | 'pollMs'>> = {}
): Promise<void> {
  const program = new Command()
  program
    .name('smartflows')
    .description(
      'Subscription-native multi-agent planning & software factory over vendor coding-agent CLIs'
    )
    .version(version)
    .option('-C, --repo <dir>', 'Target repository root', process.cwd())
    .option('--direct', 'Run directly in this process without delegating to smartflows serve', false)
  const ctx = createCliContext(program, {
    confirm: confirmBatchIfRequired,
    ask: askYesNo,
    spawnDetached: overrides.spawnDetached ?? spawnDetached,
    onEvent: printLiveEvent
  })
  ctx.pollMs = overrides.pollMs ?? ctx.pollMs

  /** Detaches a planning command. The task has to exist and the batch has to be confirmed. */
  const detachPlanning = (engine: SmartFlowsEngine, slug: string, name: string): Promise<void> => {
    const taskDir = engine.getTaskDir(slug)
    const repo = ctx.repoRoot() === process.cwd() ? '' : `-C ${shellQuote(ctx.repoRoot())} `
    return detachAndWait(ctx, {
      slug,
      taskDir,
      name,
      waitCommand: `smartflows ${repo}wait ${slug} --until-pause`,
      isRegistered: (child) => hasRegisteredRun(taskDir, child)
    })
  }

  // ── smartflows install (global skills + ~/.local/bin + optional repo init) ──
  program
    .command('install')
    .description(
      'Install SmartFlows global AI agent skills (~/.agents/skills & ~/.claude/skills), link ~/.local/bin/smartflows, and run doctor'
    )
    .option('--no-link-bin', 'Skip linking ~/.local/bin/smartflows')
    .option('--init', 'Also initialize smartflows.json and register current repo', false)
    .option(
      '--preset <name>',
      'Preset template when --init is used (plan-standard | plan-deep | full-factory | quick-build)'
    )
    .option('--lean-pr', 'Set git.ignoreIntermediateArtifacts=true when --init is used', false)
    .action(async (opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const res = runGlobalInstall({
        linkLocalBin: opts.linkBin,
        initRepoRoot: opts.init ? repoRoot : undefined,
        preset: opts.preset as PresetName | undefined,
        leanPr: opts.leanPr
      })
      console.log('SmartFlows Global Setup Complete:')
      for (const sp of res.installedSkillPaths) {
        console.log(`  ✔ Installed agent skill: ${sp}`)
      }
      if (res.linkedBinPath) {
        console.log(`  ✔ Linked CLI binary:     ${res.linkedBinPath}`)
      } else if (res.skippedBinLinkReason) {
        console.log(`  ℹ Binary link note:      ${res.skippedBinLinkReason}`)
      }
      if (res.initializedConfigPath) {
        console.log(`  ✔ Project config ready:  ${res.initializedConfigPath}`)
      }
      if (res.registeredProjectPath) {
        console.log(`  ✔ Registered project:    ${res.registeredProjectPath}`)
      }
      console.log('')
      const engine = new SmartFlowsEngine({ repoRoot })
      const report = await engine.doctor({ includeUsageProbe: false })
      console.log(
        `Doctor check: ${report.overallHealthy ? 'HEALTHY (ready in any repository)' : 'ACTION NEEDED (run `smartflows doctor` for details)'}`
      )
    })

  // ── smartflows init (onboard current project repo) ──────────────────
  program
    .command('init')
    .description('Initialize smartflows.json in the target repository and register it in ~/.smartflows/projects.json')
    .option(
      '--preset <name>',
      'Preset template (plan-standard | plan-deep | full-factory | quick-build)'
    )
    .option('--lean-pr', 'Set git.ignoreIntermediateArtifacts=true for lean feature PRs', false)
    .option('--overwrite', 'Overwrite existing smartflows.json', false)
    .action(async (opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const res = runProjectInit({
        repoRoot,
        preset: opts.preset as PresetName | undefined,
        leanPr: opts.leanPr,
        overwrite: opts.overwrite
      })
      console.log(
        `${res.createdConfig ? 'Created' : 'Verified existing'} ${res.configPath}`
      )
      console.log(`Registered repository '${res.registeredProjectPath}' in ~/.smartflows/projects.json`)
    })

  // ── smartflows doctor ───────────────────────────────────────────────
  program
    .command('doctor')
    .description('Verify CLI installations, subscription auth, quotas, and worktree health')
    .option('--json', 'Emit JSON report', false)
    .option('--init-config', 'Write default smartflows.json if absent', false)
    .action(async (opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      if (opts.initConfig) ensureDefaultConfigOnDisk(repoRoot)
      const engine = new SmartFlowsEngine({ repoRoot })
      const report = await engine.doctor()
      // Not part of `overallHealthy`: the installation is fine, only a process is old.
      if ((await probeLocalServer(engine.getProjectConfig())) === 'outdated') {
        report.warnings.push(
          'The running server is from another build. Restart `smartflows serve`, or use `--direct`.'
        )
      }
      if (opts.json) {
        console.log(JSON.stringify(report, null, 2))
        return
      }
      console.log(`SmartFlows Doctor — ${report.repoRoot}`)
      console.log(
        `Preset: ${report.preset} (${report.configExists ? 'smartflows.json' : 'built-in default'}) · Overall: ${report.overallHealthy ? 'HEALTHY' : 'ACTION NEEDED'}`
      )
      console.log('\nConfigured Agents:')
      for (const a of report.agents) {
        const mark = a.callable ? '✔' : a.fallbackAgentId ? '⚠' : '✖'
        const ver = a.version ? ` v${a.version}` : ''
        const fb = !a.callable && a.fallbackAgentId ? ` → fallback: ${a.fallbackAgentId}` : ''
        console.log(
          `  ${mark} ${a.agentId.padEnd(13)} [${a.provider}${ver} · ${a.model} · ${a.family}] — ${a.detail}${fb}`
        )
      }
      console.log(
        `\nTools: git=${report.tools.git ?? 'MISSING'} · gh=${report.tools.gh ?? 'MISSING'} · ffmpeg=${report.tools.ffmpeg ?? 'MISSING'} · ffprobe=${report.tools.ffprobe ?? 'MISSING'}`
      )
      if (report.sandbox) {
        console.log(`\n${describeSandbox(report.sandbox).join('\n')}`)
      }
      if (report.prunedOrphanSnapshots.length > 0) {
        console.log(`Pruned ${report.prunedOrphanSnapshots.length} orphaned worktree snapshot(s).`)
      }
      for (const w of report.warnings) {
        console.log(`  ⚠ ${w}`)
      }
    })

  // ── smartflows new <slug> ───────────────────────────────────────────
  program
    .command('new <slug>')
    .description('Initialize a new task directory under tasks/<slug>/')
    .option('--workflow <name>', 'Workflow name (built-in preset or project workflow)')
    .option(
      '--preset <name>',
      'Legacy alias for --workflow (plan-standard | plan-deep | full-factory | quick-build)'
    )
    .option('--brief-file <path>', 'Copy initial 00-task-brief.md from file')
    .option('--brief <text>', 'Inline brief markdown text')
    .action(async (slug: string, opts) => {
      if (
        opts.workflow !== undefined &&
        opts.preset !== undefined &&
        opts.workflow !== opts.preset
      ) {
        throw new Error(
          `Conflicting options: --workflow '${opts.workflow}' and --preset '${opts.preset}' specify different workflows.`
        )
      }
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot })
      const { raw } = loadProjectConfig(repoRoot)
      let workflow: WorkflowChoice = null
      if (opts.workflow !== undefined) {
        workflow = opts.workflow
      } else if (opts.preset !== undefined) {
        workflow = choiceFromLegacyPreset(raw, opts.preset)
      }
      const created = await engine.createTask({
        slug,
        workflow,
        briefFilePath: opts.briefFile,
        briefContent: opts.brief
      })
      console.log(`Created task '${created.slug}' at ${created.taskDir}`)
      console.log(`Edit brief: ${path.join(created.taskDir, '00-task-brief.md')}`)
      if (workflow !== null && namedDefaultDiffersFromProject(raw, workflow)) {
        console.error(formatNamedDefaultHint(workflow))
      }
    })

  // ── smartflows plan <slug> ──────────────────────────────────────────
  program
    .command('plan <slug>')
    .description('Run inventory -> conditional Clarify Gate -> blind proposals -> cross-reviews')
    .option('--agents <list>', 'Comma-separated planner agent IDs')
    .option('--reviews-per-plan <n>', 'Number of cross-reviews per plan or "all-peers"')
    .option('--no-include-working-tree', 'Use committed HEAD only without dirty local edits')
    .option('--skip-clarify', 'Skip conditional clarify pass', false)
    .option('--notes <text>', 'Attach scoped human note')
    .option('--detach', 'Run in background and return immediately', false)
    .option('-y, --yes', 'Confirm large batches automatically', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      const projectConfig = engine.getProjectConfig()
      await engine.requireTask(slug)
      const { config } = await engine.requireTaskConfig(slug)
      const agents = parseAgentList(opts.agents)
      const reviewsPerPlan = parseReviewsPerPlan(opts.reviewsPerPlan)
      const detections = await engine.registry.detectAll()

      let skipClarify = Boolean(opts.skipClarify)
      if (!skipClarify) {
        const { taskDir, manifest } = await engine.getTaskStatus(slug)
        skipClarify = isClarifyAnsweredForCurrentBrief(taskDir, manifest)
      }

      const preview = previewBatchCost({
        action: 'plan',
        config,
        agents,
        reviewsPerPlan,
        skipClarify,
        detections
      })
      await confirmBatchIfRequired(preview, opts.yes)

      if (opts.detach) return detachPlanning(engine, slug, 'plan')

      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config: projectConfig,
          repoRoot,
          slug,
          action: 'plan',
          payload: {
            agents,
            reviewsPerPlan,
            includeWorkingTree: opts.includeWorkingTree,
            skipClarify: opts.skipClarify,
            notes: opts.notes
          }
        })
        if (delegated.delegated) {
          console.log(JSON.stringify(delegated.data, null, 2))
          if (delegated.data?.pausedAtClarify) process.exitCode = 42
          return
        }
      }

      const res = await engine.runPlanBatch({
        slug,
        agents,
        reviewsPerPlan,
        includeWorkingTree: opts.includeWorkingTree,
        skipClarify: opts.skipClarify,
        notes: opts.notes
      })

      if (res.pausedAtClarify) {
        console.log(
          `Paused at Clarify Gate (${res.clarifications?.questions.length ?? 0} question(s)). Answer via Web UI or 'smartflows clarify ${slug}'.`
        )
        process.exitCode = 42
        return
      }
      console.log(
        `Workbench ready for '${slug}': proposals=[${res.proposalsCreated.join(', ')}], reviews=[${res.reviewsCreated.join(', ')}]`
      )
    })

  // ── smartflows clarify <slug> ───────────────────────────────────────
  program
    .command('clarify <slug>')
    .description('Answer Clarify Gate questions via key=value pairs or accept defaults')
    .option('-a, --answer <pair...>', 'Question answers as QID=answer')
    .option('--defaults', 'Accept defaultOption for any unanswered question', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot })
      const answers: Record<string, string> = {}
      for (const pair of (opts.answer as string[] | undefined) ?? []) {
        const eq = pair.indexOf('=')
        if (eq > 0) {
          answers[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
        }
      }
      if (Object.keys(answers).length === 0 && !opts.defaults) {
        throw new Error('Provide --answer Q01="..." or --defaults')
      }
      const updated = await engine.answerClarifications({ slug, answers })
      console.log(`Recorded ${updated.questions.length} clarification answer(s) for '${slug}'.`)
    })

  // ── smartflows propose <slug> ───────────────────────────────────────
  program
    .command('propose <slug>')
    .description('Request 1..N additional Plan Proposals (informed or --blind)')
    .option('--agents <list>', 'Comma-separated planner agent IDs')
    .option('--notes <text>', 'Revisions / extra-notes directive')
    .option('--blind', 'Run blind without seeing prior proposals/reviews', false)
    .option('--auto-review', 'Automatically trigger cross-reviews on new proposals', false)
    .option('--no-include-working-tree', 'Exclude uncommitted working tree changes')
    .option('--detach', 'Run in background', false)
    .option('-y, --yes', 'Confirm large batches automatically', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      const projectConfig = engine.getProjectConfig()
      await engine.requireTask(slug)
      const { config } = await engine.requireTaskConfig(slug)
      const agents = parseAgentList(opts.agents)
      const detections = await engine.registry.detectAll()

      await confirmBatchIfRequired(
        previewBatchCost({
          action: 'propose',
          config,
          agents,
          autoReview: opts.autoReview,
          detections
        }),
        opts.yes
      )

      if (opts.detach) return detachPlanning(engine, slug, 'propose')

      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config: projectConfig,
          repoRoot,
          slug,
          action: 'propose',
          payload: {
            agents,
            blind: opts.blind,
            notes: opts.notes,
            autoReview: opts.autoReview,
            includeWorkingTree: opts.includeWorkingTree
          }
        })
        if (delegated.delegated) {
          console.log(JSON.stringify(delegated.data, null, 2))
          return
        }
      }

      const res = await engine.runPropose({
        slug,
        agents,
        blind: opts.blind,
        notes: opts.notes,
        autoReview: opts.autoReview,
        includeWorkingTree: opts.includeWorkingTree
      })
      console.log(
        `Created proposal(s): ${res.createdProposalIds.join(', ')}${res.createdReviewIds.length > 0 ? ` · reviews: ${res.createdReviewIds.join(', ')}` : ''}`
      )
    })

  // ── smartflows review <slug> ────────────────────────────────────────
  program
    .command('review <slug>')
    .description('Run 1..N read-only reviews targeting a proposal (P01..PNN) or master')
    .requiredOption('--target <id>', 'Target proposal ID (e.g. P01) or "master"')
    .option('--rubric <spec>', 'Named rubric (builtin:cross-review, builtin:plan-sufficiency, builtin:security, or prompts/*.md)')
    .option('--agents <list>', 'Comma-separated reviewer agent IDs')
    .option('--notes <text>', 'Optional focus notes for reviewers')
    .option('--no-include-working-tree', 'Exclude uncommitted working tree changes')
    .option('--detach', 'Run in background', false)
    .option('-y, --yes', 'Confirm large batches automatically', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      const projectConfig = engine.getProjectConfig()
      await engine.requireTask(slug)
      const { config } = await engine.requireTaskConfig(slug)
      const agents = parseAgentList(opts.agents)
      const detections = await engine.registry.detectAll()

      await confirmBatchIfRequired(
        previewBatchCost({ action: 'review', config, agents, detections }),
        opts.yes
      )

      if (opts.detach) return detachPlanning(engine, slug, 'review')

      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config: projectConfig,
          repoRoot,
          slug,
          action: 'review',
          payload: {
            target: opts.target,
            rubric: opts.rubric,
            agents,
            notes: opts.notes,
            includeWorkingTree: opts.includeWorkingTree
          }
        })
        if (delegated.delegated) {
          console.log(JSON.stringify(delegated.data, null, 2))
          return
        }
      }

      const res = await engine.runReview({
        slug,
        target: opts.target,
        rubric: opts.rubric,
        agents,
        notes: opts.notes,
        includeWorkingTree: opts.includeWorkingTree
      })
      console.log(`Completed review(s): ${res.createdReviewIds.join(', ')}`)
    })

  // ── smartflows master <slug> ────────────────────────────────────────
  program
    .command('master <slug>')
    .description('Synthesize or revise 02-master-plan.md + 02-findings-ledger.json and run masterReviewPasses[]')
    .option('--agent <id>', 'Override synthesizer agent ID')
    .option('--notes <text>', 'Revisions / extra-notes directive')
    .option('--approve-if-clean', 'Record APPROVED_AUTO when all passes approve', false)
    .option('--passes <ids>', 'Comma-separated subset of pass IDs to run')
    .option('--only-passes', 'Re-run passes on current 02-master-plan.md without re-synthesizing first', false)
    .option('--from-escalation', 'Revise the plan from the open implementation escalations', false)
    .option('--force', 'Proceed even if parallel propose/review runs are in flight', false)
    .option('--no-include-working-tree', 'Exclude uncommitted working tree changes')
    .option('--detach', 'Run in background', false)
    .option('-y, --yes', 'Confirm large batches automatically', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      const projectConfig = engine.getProjectConfig()
      await engine.requireTask(slug)
      const { config } = await engine.requireTaskConfig(slug)
      const detections = await engine.registry.detectAll()

      await confirmBatchIfRequired(
        previewBatchCost({
          action: 'master',
          config,
          agents: opts.agent ? [opts.agent] : undefined,
          skipInitialSynthesis: opts.onlyPasses,
          detections
        }),
        opts.yes
      )

      if (opts.detach) return detachPlanning(engine, slug, 'master')

      const onlyPassIds = parseAgentList(opts.passes)

      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config: projectConfig,
          repoRoot,
          slug,
          action: 'master',
          payload: {
            agent: opts.agent,
            notes: opts.notes,
            approveIfClean: opts.approveIfClean,
            force: opts.force,
            onlyPassIds,
            skipInitialSynthesis: opts.onlyPasses,
            includeWorkingTree: opts.includeWorkingTree,
            fromEscalation: opts.fromEscalation
          }
        })
        if (delegated.delegated) {
          console.log(JSON.stringify(delegated.data, null, 2))
          return
        }
      }

      const res = await engine.runMaster({
        slug,
        agent: opts.agent,
        notes: opts.notes,
        approveIfClean: opts.approveIfClean,
        force: opts.force,
        onlyPassIds,
        skipInitialSynthesis: opts.onlyPasses,
        includeWorkingTree: opts.includeWorkingTree,
        fromEscalation: opts.fromEscalation
      })

      if (res.status === 'conflict') {
        console.error(
          `CAS CONFLICT: 02-master-plan.md was edited concurrently. Candidate saved at ${res.conflictCandidatePath}.`
        )
        process.exitCode = 42
        return
      }

      console.log(
        `Master plan v${res.revision ?? '?'} (${res.status}) · sha256=${res.masterSha256?.slice(0, 12) ?? 'n/a'}${res.autoApproved ? ' [APPROVED_AUTO]' : ''}`
      )
    })

  // ── smartflows approve <slug> ───────────────────────────────────────
  program
    .command('approve <slug>')
    .description('Record human approval on 02-master-plan.md (supports diff-based human edit approval)')
    .option('--split', 'Immediately run smartflows split after approving', false)
    .option('--acknowledge-stale-brief', 'Acknowledge artifacts created against an earlier brief revision', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      const projectConfig = engine.getProjectConfig()
      await engine.requireTaskConfig(slug)

      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config: projectConfig,
          repoRoot,
          slug,
          action: 'approve',
          payload: {
            split: opts.split,
            acknowledgeStaleBrief: opts.acknowledgeStaleBrief
          }
        })
        if (delegated.delegated) {
          console.log(JSON.stringify(delegated.data, null, 2))
          // stdout must stay valid JSON.
          printSubtaskSizing(delegated.data?.splitGraph, slug, process.stderr)
          return
        }
      }

      const res = await engine.runApprove({
        slug,
        split: opts.split,
        acknowledgeStaleBrief: opts.acknowledgeStaleBrief
      })
      console.log(
        `APPROVED '${slug}' on sha256=${res.approvedSha256.slice(0, 12)}${res.diffApproved ? ` (diff-approved against verified ${res.passesVerifiedOnSha256?.slice(0, 12)})` : ''}`
      )
      if (res.splitGraph) {
        console.log(`Decomposed into ${res.splitGraph.subtasks.length} subtask(s).`)
        printSubtaskSizing(res.splitGraph, slug, process.stdout)
      }
    })

  // ── smartflows split <slug> ─────────────────────────────────────────
  program
    .command('split <slug>')
    .description('Decompose an APPROVED 02-master-plan.md into data/03-task-graph.json and subtasks/TNN-*.md')
    .option('--agent <id>', 'Override decomposer agent ID')
    .option('--no-include-working-tree', 'Exclude uncommitted working tree changes')
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      const projectConfig = engine.getProjectConfig()
      await engine.requireTaskConfig(slug)

      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config: projectConfig,
          repoRoot,
          slug,
          action: 'split',
          payload: {
            agent: opts.agent,
            includeWorkingTree: opts.includeWorkingTree
          }
        })
        if (delegated.delegated) {
          console.log(JSON.stringify(delegated.data, null, 2))
          // stdout must stay valid JSON.
          printSubtaskSizing(delegated.data?.taskGraph, slug, process.stderr)
          return
        }
      }

      const res = await engine.runSplit({
        slug,
        agent: opts.agent,
        includeWorkingTree: opts.includeWorkingTree
      })
      console.log(
        `Generated ${res.renderedFiles.length} subtask file(s): ${res.renderedFiles.join(', ')}`
      )
      printSubtaskSizing(res.taskGraph, slug, process.stdout)
    })

  // ── smartflows archive-proposal <slug> <proposalId> ─────────────
  program
    .command('archive-proposal <slug> <proposalId>')
    .description('Mark a proposal inactive (or --restore to active)')
    .option('--restore', 'Restore proposal to active status', false)
    .action(async (slug: string, proposalId: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot })
      const state = await engine.setProposalStatus(
        slug,
        proposalId,
        opts.restore ? 'active' : 'inactive'
      )
      console.log(
        `Proposal ${proposalId.toUpperCase()} is now ${opts.restore ? 'active' : 'inactive'} (task badge: ${state.badge}).`
      )
    })

  // ── smartflows resolve-conflict <slug> ──────────────────────────────
  program
    .command('resolve-conflict <slug>')
    .description('Resolve a CAS conflict on 02-master-plan.md')
    .requiredOption(
      '--strategy <mode>',
      'keep-human | accept-candidate | merge'
    )
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot, onEvent: printLiveEvent })
      if (!['keep-human', 'accept-candidate', 'merge'].includes(opts.strategy)) {
        throw new Error(`Invalid --strategy '${opts.strategy}'`)
      }
      const state = await engine.resolveConflict({
        slug,
        strategy: opts.strategy
      })
      // A merge stages a new candidate if the plan was edited while it ran.
      if (state.conflict) {
        console.error(
          `CAS CONFLICT: 02-master-plan.md was edited concurrently. Candidate saved at ${state.conflict.candidatePath}.`
        )
        process.exitCode = 42
        return
      }
      console.log(`Conflict resolved via '${opts.strategy}' (task badge: ${state.badge}).`)
    })

  // ── smartflows complete <slug> ──────────────────────────────────────
  program
    .command('complete <slug>')
    .description('Manually mark a task as COMPLETED (removes it from Needs Attention)')
    .option('--note <text>', 'Optional completion note')
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const config = loadProjectConfig(repoRoot).effective
      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config,
          repoRoot,
          slug,
          action: 'complete',
          payload: { note: opts.note }
        })
        if (delegated.delegated) {
          console.log(`Marked '${slug}' as COMPLETED.`)
          return
        }
      }
      const engine = new SmartFlowsEngine({ repoRoot })
      const state = await engine.setTaskResolution({
        slug,
        status: 'COMPLETED',
        note: opts.note
      })
      console.log(`Marked '${state.slug}' as [${state.badge}].`)
    })

  // ── smartflows cancel <slug> ────────────────────────────────────────
  program
    .command('cancel <slug>')
    .description('Cancel a task (aborts any in-flight runs and marks it CANCELLED)')
    .option('--note <text>', 'Optional cancellation reason')
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const config = loadProjectConfig(repoRoot).effective
      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config,
          repoRoot,
          slug,
          action: 'cancel',
          payload: { note: opts.note }
        })
        if (delegated.delegated) {
          console.log(`Cancelled '${slug}'.`)
          return
        }
      }
      const engine = new SmartFlowsEngine({ repoRoot })
      const state = await engine.setTaskResolution({
        slug,
        status: 'CANCELLED',
        note: opts.note
      })
      console.log(`Marked '${state.slug}' as [${state.badge}].`)
    })

  // ── smartflows reopen <slug> ────────────────────────────────────────
  program
    .command('reopen <slug>')
    .description('Reopen a COMPLETED or CANCELLED task back to its computed artifact state')
    .action(async (slug: string) => {
      const repoRoot = path.resolve(program.opts().repo)
      const config = loadProjectConfig(repoRoot).effective
      if (!program.opts().direct) {
        const delegated = await delegateActionToServer({
          config,
          repoRoot,
          slug,
          action: 'reopen',
          payload: {}
        })
        if (delegated.delegated) {
          const nextBadge = (delegated.data as any)?.result?.badge ?? 'OPEN'
          console.log(`Reopened '${slug}' (task badge: ${nextBadge}).`)
          return
        }
      }
      const engine = new SmartFlowsEngine({ repoRoot })
      const state = await engine.setTaskResolution({
        slug,
        status: 'OPEN'
      })
      console.log(`Reopened '${state.slug}' (task badge: [${state.badge}]).`)
    })

  // ── smartflows run <slug> ───────────────────────────────────────────
  program
    .command('run <slug>')
    .description('Drive task forward until next human pause, including implementation when it is enabled (exits 42 when paused)')
    .option('--detach', 'Run in background', false)
    .option('-y, --yes', 'Confirm large batches automatically', false)
    .action((slug: string, opts) =>
      runAction(ctx, slug, opts, (id) => detachPlanning(ctx.createEngine(ctx.repoRoot()), id, 'run'))
    )

  registerWorkflowCommands(program, ctx)
  registerImplementCommands(program, ctx)
  registerSandboxCommands(program, ctx)

  // ── smartflows status [slug] ────────────────────────────────────────
  program
    .command('status [slug]')
    .description('Inspect computed artifact-hash readiness state for one or all tasks')
    .option('--json', 'Emit JSON', false)
    .action(async (slug: string | undefined, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      const engine = new SmartFlowsEngine({ repoRoot })
      if (slug) {
        const { manifest, state, workflow, taskDir } = await engine.getTaskStatus(slug)
        if (opts.json) {
          console.log(JSON.stringify({ manifest, state, workflow }, null, 2))
          return
        }
        console.log(`Task: ${state.slug} [${state.badge}]`)
        for (const line of formatTaskWorkflowStatus(state.slug, workflow, state.workflowIssue)) {
          console.log(line)
        }
        console.log(
          `Proposals: ${state.activeProposalCount} active (${state.inactiveProposalCount} inactive) · Reviews: ${state.proposalReviewCount}`
        )
        console.log(
          `Active Required Findings: ${state.activeRequiredFindings.length} · In-Flight Runs: ${state.inFlightRuns.length}`
        )
        if (state.masterPlanState.exists) {
          const passes = state.masterPlanState.passStatuses
            .map((p) => `${p.passId}:${p.verified ? `OK(${p.verifiedVia})` : 'OPEN'}`)
            .join(', ')
          console.log(
            `Master Plan: sha=${state.masterPlanState.diskSha256?.slice(0, 12)} · headings=${state.masterPlanState.headingsCheck?.ok ? 'OK' : 'FAIL'} · findingsLedger=${state.masterPlanState.findingsLedgerCheck?.ok ? 'OK' : 'FAIL'} · passes=[${passes}]`
          )
        }
        if (state.hasStaleArtifacts) {
          console.log(`⚠ Stale brief on: ${state.staleArtifactIds.join(', ')}`)
        }
        if (state.conflict) {
          console.log(`✖ CAS Conflict: candidate at ${state.conflict.candidatePath}`)
        }
        if (state.resolution) {
          console.log(
            `Resolution: ${state.resolution.status} by ${state.resolution.resolvedBy} at ${state.resolution.resolvedAt}${state.resolution.note ? ` — "${state.resolution.note}"` : ''}`
          )
        }
        for (const line of describeImplementation({ repoRoot, slug: state.slug, taskDir }, state)) {
          console.log(line)
        }
        return
      }

      const { statuses: items, unreadable } = await engine.listTaskStatuses()
      if (opts.json) {
        console.log(
          JSON.stringify(
            [
              ...items.map((x) => ({
                slug: x.state.slug,
                badge: x.state.badge,
                workflow: x.workflow,
                state: x.state
              })),
              ...unreadable
            ],
            null,
            2
          )
        )
        return
      }
      if (items.length === 0 && unreadable.length === 0) {
        console.log('No tasks found.')
        return
      }
      for (const { state, workflow } of items) {
        const wfTag = state.workflowIssue
          ? `workflow=${workflow.name} (MISSING; valid: ${state.workflowIssue.validNames.join(', ')})`
          : `workflow=${workflow.name}`
        console.log(
          `${state.slug.padEnd(26)} [${state.badge}] — ${wfTag}, proposals=${state.activeProposalCount}, inFlight=${state.inFlightRuns.length}${state.implementation?.started ? `, landed=${state.implementation.landedSubtaskIds.length}/${state.implementation.subtasks.length}` : ''}`
        )
      }
      for (const { slug, error } of unreadable) {
        console.log(`${slug.padEnd(26)} [UNREADABLE] — ${error}`)
      }
    })

  // ── smartflows wait <slug> ──────────────────────────────────────────
  program
    .command('wait <slug>')
    .description('Wait until all in-flight runs on <slug> reach a human pause or completion')
    .option('--until-pause', 'Return exit code 42 when paused at a human gate', true)
    .option('--timeout-minutes <n>', 'Maximum wait time in minutes', '90')
    .option('--json', 'Emit JSON state when settled', false)
    .action(async (slug: string, opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      await waitForTask({
        engine: new SmartFlowsEngine({ repoRoot }),
        repoRoot,
        slug,
        untilPause: opts.untilPause,
        json: opts.json,
        timeoutMs: Math.max(1, Number(opts.timeoutMinutes) || 90) * 60_000,
        out: (line) => console.log(line),
        setExitCode: (code) => {
          process.exitCode = code
        }
      })
    })

  // ── smartflows trigger ──────────────────────────────────────────────
  program
    .command('trigger')
    .description('Notify a running smartflows serve instance about a GitHub issue trigger (RelayRunner / scripts)')
    .requiredOption('--issue <n>', 'GitHub issue number')
    .option('--comment-id <id>', 'Triggering GitHub comment ID')
    .option('--event-id <id>', 'Triggering GitHub issue event ID')
    .option('--server-url <url>', 'Override SmartFlows server base URL')
    .action(async (opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      process.exitCode = await runTriggerCommand({
        issue: opts.issue,
        commentId: opts.commentId,
        eventId: opts.eventId,
        repo: repoRoot,
        serverUrl: opts.serverUrl
      })
    })

  // ── smartflows serve ────────────────────────────────────────────────
  program
    .command('serve')
    .description('Start localhost SmartFlows HTTP + SSE server and Planning Workbench Web UI')
    .option('--host <host>', 'Bind host')
    .option('--port <port>', 'Bind port')
    .option('--print-systemd-unit', 'Print a user systemd service unit to stdout and exit', false)
    .action(async (opts) => {
      const repoRoot = path.resolve(program.opts().repo)
      if (opts.printSystemdUnit) {
        let cliPath = process.argv[1] ?? 'smartflows'
        try {
          cliPath = fs.realpathSync(cliPath)
        } catch {
          /* keep original argv[1] */
        }
        process.stdout.write(
          renderSystemdUnit({
            nodePath: process.execPath,
            cliPath,
            repoRoot,
            pathEnv: process.env.PATH
          })
        )
        return
      }
      const config = loadProjectConfig(repoRoot).effective
      const host = opts.host ?? config.server.host
      const port = opts.port ? parseInt(opts.port, 10) : config.server.port

      const handle = await startSmartFlowsServer({
        defaultRepoRoot: repoRoot,
        host,
        port,
        allowedHosts: config.server.allowedHosts
      })

      console.log(`SmartFlows Server listening on http://${handle.host}:${handle.port}`)
      console.log(`Bootstrap Web UI session URL (token auto-exchanged for HttpOnly cookie):`)
      console.log(`  ${handle.bootstrapUrl}`)

      const shutdown = async (): Promise<void> => {
        console.log('\nShutting down SmartFlows server...')
        await handle.close()
        process.exit(0)
      }
      process.on('SIGINT', () => void shutdown())
      process.on('SIGTERM', () => void shutdown())
    })

  await program.parseAsync(argv)
}

// Run automatically when invoked as the CLI entrypoint
const isEntry =
  process.argv[1] &&
  (process.argv[1].endsWith('/bin.ts') ||
    process.argv[1].endsWith('/bin.js') ||
    process.argv[1].endsWith('/smartflows'))

if (isEntry) {
  runCli().catch((err) => {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
