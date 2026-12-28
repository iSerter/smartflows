import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadProjectConfig, saveProjectConfig } from '../engine/configLoader'
import { getSmartFlowsHomeDir, writeTextAtomic } from '../engine/utils'
import { PRESET_NAMES, PresetNameSchema, type PresetName } from '../schemas/config'
import { ProjectsRegistry } from '../server/projectsRegistry'

function validatePresetOption(preset: string | undefined): PresetName | undefined {
  if (preset === undefined) return undefined
  const parsed = PresetNameSchema.safeParse(preset)
  if (!parsed.success) {
    throw new Error(
      `Unknown preset '${preset}'. Valid presets: ${PRESET_NAMES.join(', ')}`
    )
  }
  return parsed.data
}

export interface GlobalInstallOptions {
  /** Override user home directory (used in tests; defaults to `os.homedir()`). */
  userHomeDir?: string
  /** Override SmartFlows state dir (`~/.smartflows`). */
  smartFlowsHomeDir?: string
  /** Whether to link `~/.local/bin/smartflows` when installed persistently. Default true. */
  linkLocalBin?: boolean
  /** Optional repository root to initialize/register during install. */
  initRepoRoot?: string
  preset?: PresetName
  leanPr?: boolean
}

export interface GlobalInstallResult {
  installedSkillPaths: string[]
  linkedBinPath?: string
  skippedBinLinkReason?: string
  initializedConfigPath?: string
  registeredProjectPath?: string
}

function locateBundledSkillMarkdown(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(moduleDir, '../../.agents/skills/smartflows/SKILL.md'),
    path.resolve(moduleDir, '../.agents/skills/smartflows/SKILL.md'),
    path.resolve(process.cwd(), '.agents/skills/smartflows/SKILL.md')
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf-8')
    }
  }
  throw new Error('Could not locate packaged .agents/skills/smartflows/SKILL.md')
}

function locateInstalledCliBinJs(): string | null {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(moduleDir, './bin.js'),
    path.resolve(moduleDir, './cli/bin.js'),
    path.resolve(moduleDir, '../../dist/cli/bin.js')
  ]
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

/**
 * `smartflows install` (or `npx @iserter/smartflows install`):
 * 1. Copies `SKILL.md` into `~/.agents/skills/smartflows/SKILL.md` (Antigravity,
 *    OpenCode, Codex) and `~/.claude/skills/smartflows/SKILL.md` (Claude Code).
 * 2. Links `~/.local/bin/smartflows` when running from a persistent install (not an
 *    ephemeral `_npx` / `dlx` cache) so `smartflows` survives `nvm` Node switches.
 * 3. Optionally initializes `smartflows.json` and registers the current git repository
 *    in `~/.smartflows/projects.json` for `smartflows serve`.
 */
export function runGlobalInstall(opts: GlobalInstallOptions = {}): GlobalInstallResult {
  const validatedPreset = validatePresetOption(opts.preset)
  const home = opts.userHomeDir ?? os.homedir()
  const sfHome = opts.smartFlowsHomeDir ?? (opts.userHomeDir ? path.join(home, '.smartflows') : getSmartFlowsHomeDir())
  const skillMarkdown = locateBundledSkillMarkdown()

  const skillTargets = [
    path.join(home, '.agents', 'skills', 'smartflows', 'SKILL.md'),
    path.join(home, '.claude', 'skills', 'smartflows', 'SKILL.md')
  ]

  const installedSkillPaths: string[] = []
  for (const target of skillTargets) {
    writeTextAtomic(target, skillMarkdown, 0o644)
    installedSkillPaths.push(target)
  }

  let linkedBinPath: string | undefined
  let skippedBinLinkReason: string | undefined

  if (opts.linkLocalBin !== false && process.platform !== 'win32') {
    const binJs = locateInstalledCliBinJs()
    if (!binJs) {
      skippedBinLinkReason = 'Compiled dist/cli/bin.js not found'
    } else if (binJs.includes('_npx') || binJs.includes('dlx-')) {
      skippedBinLinkReason =
        'Running from ephemeral npx/dlx cache; run `npm install -g @iserter/smartflows` for a permanent `smartflows` binary on PATH.'
    } else {
      const localBinDir = path.join(home, '.local', 'bin')
      fs.mkdirSync(localBinDir, { recursive: true })
      try {
        fs.chmodSync(binJs, 0o755)
      } catch {
        /* ignore */
      }
      const targetLink = path.join(localBinDir, 'smartflows')
      try {
        if (fs.lstatSync(targetLink)) {
          fs.unlinkSync(targetLink)
        }
      } catch {
        /* did not exist */
      }
      fs.symlinkSync(binJs, targetLink)
      linkedBinPath = targetLink
    }
  }

  let initializedConfigPath: string | undefined
  let registeredProjectPath: string | undefined

  if (opts.initRepoRoot) {
    const initRes = runProjectInit({
      repoRoot: opts.initRepoRoot,
      smartFlowsHomeDir: sfHome,
      preset: validatedPreset,
      leanPr: opts.leanPr
    })
    initializedConfigPath = initRes.configPath
    registeredProjectPath = initRes.registeredProjectPath
  }

  return {
    installedSkillPaths,
    ...(linkedBinPath ? { linkedBinPath } : {}),
    ...(skippedBinLinkReason ? { skippedBinLinkReason } : {}),
    ...(initializedConfigPath ? { initializedConfigPath } : {}),
    ...(registeredProjectPath ? { registeredProjectPath } : {})
  }
}

export interface ProjectInitOptions {
  repoRoot: string
  smartFlowsHomeDir?: string
  preset?: PresetName
  leanPr?: boolean
  overwrite?: boolean
}

/**
 * `smartflows init` — Creates `smartflows.json` (if absent or `--overwrite`),
 * ensures `tasks/` exists, and registers the repository in `~/.smartflows/projects.json`
 * so it appears immediately in `smartflows serve`.
 */
export function runProjectInit(opts: ProjectInitOptions): {
  configPath: string
  createdConfig: boolean
  registeredProjectPath: string
} {
  const validatedPreset = validatePresetOption(opts.preset)
  const repoRoot = path.resolve(opts.repoRoot)
  let createdConfig = false

  // `--overwrite` must also replace a config that cannot be parsed
  if (opts.overwrite || !loadProjectConfig(repoRoot).existsOnDisk) {
    const rawConfig: Record<string, unknown> = {
      $schema: './schemas/smartflows.schema.json',
      version: 1,
      preset: validatedPreset ?? 'plan-standard'
    }
    if (opts.leanPr) {
      rawConfig.git = { ignoreIntermediateArtifacts: true }
    }
    saveProjectConfig(repoRoot, rawConfig)
    createdConfig = true
  }

  const finalCfg = loadProjectConfig(repoRoot)
  fs.mkdirSync(path.join(repoRoot, finalCfg.effective.tasksDir), { recursive: true })

  const registry = new ProjectsRegistry(opts.smartFlowsHomeDir ?? getSmartFlowsHomeDir())
  const entry = registry.register(repoRoot)

  return {
    configPath: finalCfg.configPath,
    createdConfig,
    registeredProjectPath: entry.path
  }
}
