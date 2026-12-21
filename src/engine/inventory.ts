import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { whichBinary } from '@iserter/cli-agents'
import {
  ContextArtifactSchema,
  type ContextArtifact,
  type MediaAssetRecord,
  type MediaStreamMetadata
} from '../schemas/artifacts'
import { sha256Text } from './utils'

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'])
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'])
const AUDIO_EXTS = new Set(['.mp3', '.wav', '.m4a', '.flac', '.ogg'])
const AGENT_DOC_NAMES = new Set(['agents.md', 'claude.md', '.cursorrules', 'copilot-instructions.md'])

function tryGit(repoRoot: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 10_000
    }).trim()
  } catch {
    return null
  }
}

export function getDirtyWorkingTreePaths(repoRoot: string, tasksDir: string): string[] {
  const raw = tryGit(repoRoot, ['status', '--porcelain', '-uall'])
  if (!raw) return []
  const prefix = `${tasksDir.replace(/\/+$/, '')}/`
  const paths: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (line.length < 4) continue
    let rel = line.slice(3).trim()
    if (rel.includes(' -> ')) {
      rel = rel.split(' -> ').pop()!.trim()
    }
    rel = rel.replace(/^"(.*)"$/, '$1')
    if (!rel || rel.startsWith(prefix) || rel === tasksDir) continue
    paths.push(rel)
  }
  return [...new Set(paths)].sort()
}

function listRepoFilesFallback(rootDir: string, maxFiles = 5000): string[] {
  const out: string[] = []
  const skipDirs = new Set(['.git', 'node_modules', 'dist', '.next', 'coverage', '.smartflows'])

  const walk = (dir: string): void => {
    if (out.length >= maxFiles) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      if (out.length >= maxFiles) return
      if (ent.name === '.DS_Store') continue
      const abs = path.join(dir, ent.name)
      const rel = path.relative(rootDir, abs).split(path.sep).join('/')
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name)) continue
        walk(abs)
      } else if (ent.isFile()) {
        out.push(rel)
      }
    }
  }

  walk(rootDir)
  return out.sort()
}

export interface BuildDeterministicContextOptions {
  repoRoot: string
  taskDir: string
  tasksDir: string
  includeWorkingTree: boolean
  maxFramesPerVideo?: number
}

/**
 * Builds `data/00-context.json` 100% deterministically in TypeScript (§3.2 item 1)
 * and extracts video keyframes via `ffprobe` / `ffmpeg` into
 * `tasks/<slug>/.smartflows/assets/` so read-only planners can inspect media frames.
 */
export async function buildDeterministicContext(
  opts: BuildDeterministicContextOptions
): Promise<ContextArtifact> {
  const { repoRoot, taskDir, tasksDir, includeWorkingTree } = opts
  const maxFrames = opts.maxFramesPerVideo ?? 6

  const headSha = tryGit(repoRoot, ['rev-parse', 'HEAD'])
  const branch = tryGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])

  const trackedRaw = tryGit(repoRoot, ['ls-files'])
  let trackedFiles = trackedRaw
    ? trackedRaw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
    : listRepoFilesFallback(repoRoot)

  const dirtyPathsApplied = includeWorkingTree ? getDirtyWorkingTreePaths(repoRoot, tasksDir) : []
  if (includeWorkingTree && dirtyPathsApplied.length > 0) {
    const merged = new Set([...trackedFiles, ...dirtyPathsApplied])
    // Remove deleted dirty files
    for (const dp of dirtyPathsApplied) {
      if (!fs.existsSync(path.join(repoRoot, dp))) {
        merged.delete(dp)
      }
    }
    trackedFiles = [...merged].sort()
  }

  // Package manifests
  const packageJsonPaths = trackedFiles.filter(
    (f) => f === 'package.json' || (f.endsWith('/package.json') && f.split('/').length <= 3)
  )
  const packageManifests = packageJsonPaths.flatMap((relPath) => {
    const abs = path.join(repoRoot, relPath)
    if (!fs.existsSync(abs)) return []
    try {
      const pkg = JSON.parse(fs.readFileSync(abs, 'utf-8')) as Record<string, any>
      return [
        {
          path: relPath,
          name: typeof pkg.name === 'string' ? pkg.name : undefined,
          packageManager: typeof pkg.packageManager === 'string' ? pkg.packageManager : undefined,
          scripts:
            pkg.scripts && typeof pkg.scripts === 'object'
              ? (pkg.scripts as Record<string, string>)
              : {},
          dependencies: pkg.dependencies ? Object.keys(pkg.dependencies).sort() : [],
          devDependencies: pkg.devDependencies ? Object.keys(pkg.devDependencies).sort() : []
        }
      ]
    } catch {
      return []
    }
  })

  // Agent instruction files (AGENTS.md, CLAUDE.md, etc.)
  const agentInstructionFiles = trackedFiles.filter((f) => {
    const base = path.basename(f).toLowerCase()
    return AGENT_DOC_NAMES.has(base) || f.startsWith('.github/copilot-instructions')
  })

  // Discover media assets referenced in 00-task-brief.md or sitting inside taskDir
  const candidateMediaPaths = discoverReferencedAndLocalMedia(repoRoot, taskDir, trackedFiles)
  const ffprobeBin = await whichBinary('ffprobe')
  const ffmpegBin = await whichBinary('ffmpeg')
  const assetsRoot = path.join(taskDir, '.smartflows', 'assets')

  const mediaAssets: MediaAssetRecord[] = []
  for (const absMedia of candidateMediaPaths) {
    if (!fs.existsSync(absMedia)) continue
    const st = fs.statSync(absMedia)
    if (!st.isFile()) continue
    const rel = path.relative(repoRoot, absMedia).split(path.sep).join('/')
    const ext = path.extname(absMedia).toLowerCase()
    const kind: MediaAssetRecord['kind'] = VIDEO_EXTS.has(ext)
      ? 'video'
      : IMAGE_EXTS.has(ext)
        ? 'image'
        : AUDIO_EXTS.has(ext)
          ? 'audio'
          : 'other'

    const record: MediaAssetRecord = {
      relativePath: rel,
      kind,
      sizeBytes: st.size,
      streams: [],
      extractedFrames: []
    }

    if ((kind === 'video' || kind === 'image' || kind === 'audio') && ffprobeBin) {
      const probed = runFfprobe(ffprobeBin, absMedia)
      if (probed) {
        Object.assign(record, probed)
      }
    }

    if (kind === 'video' && ffmpegBin) {
      const assetId = `${path.basename(absMedia, ext).replace(/[^a-zA-Z0-9._-]/g, '-')}-${sha256Text(rel).slice(0, 8)}`
      const outDir = path.join(assetsRoot, assetId)
      const extracted = extractVideoKeyframes({
        ffmpegBin,
        videoPath: absMedia,
        outDir,
        taskDir,
        durationSec: record.durationSec,
        maxFrames
      })
      record.extractedFrames = extracted
    }

    mediaAssets.push(record)
  }

  return ContextArtifactSchema.parse({
    version: 1,
    generatedAt: new Date().toISOString(),
    generatedBy: 'deterministic-code',
    repoRoot,
    headSha,
    branch,
    includeWorkingTree,
    dirtyPathsApplied,
    trackedFiles: trackedFiles.slice(0, 4000),
    totalTrackedFiles: trackedFiles.length,
    packageManifests,
    agentInstructionFiles,
    mediaAssets
  })
}

function discoverReferencedAndLocalMedia(
  repoRoot: string,
  taskDir: string,
  trackedFiles: string[]
): string[] {
  const found = new Set<string>()
  const briefPath = path.join(taskDir, '00-task-brief.md')
  const isMediaExt = (p: string): boolean => {
    const ext = path.extname(p).toLowerCase()
    return VIDEO_EXTS.has(ext) || IMAGE_EXTS.has(ext) || AUDIO_EXTS.has(ext)
  }

  if (fs.existsSync(briefPath)) {
    const brief = fs.readFileSync(briefPath, 'utf-8')
    const tokenRegex = /(?:`|\]\(|@\[|\s|^)([A-Za-z0-9_./-]+\.(?:mp4|mov|webm|mkv|png|jpg|jpeg|webp|gif|mp3|wav))(?:`|\)|\]|\s|$|[.,;:])/gi
    let m: RegExpExecArray | null
    while ((m = tokenRegex.exec(brief)) !== null) {
      const ref = m[1]!
      for (const base of [repoRoot, taskDir]) {
        const candidate = path.resolve(base, ref)
        if (candidate.startsWith(repoRoot) && fs.existsSync(candidate)) {
          found.add(candidate)
        }
      }
    }
  }

  // Any media files placed directly inside taskDir (excluding .smartflows/)
  if (fs.existsSync(taskDir)) {
    for (const ent of fs.readdirSync(taskDir, { withFileTypes: true })) {
      if (ent.isFile() && isMediaExt(ent.name)) {
        found.add(path.join(taskDir, ent.name))
      }
    }
  }

  // Also include tracked video files if small count (<= 10)
  const trackedVideos = trackedFiles.filter((f) => VIDEO_EXTS.has(path.extname(f).toLowerCase()))
  if (trackedVideos.length <= 10) {
    for (const tv of trackedVideos) {
      found.add(path.join(repoRoot, tv))
    }
  }

  return [...found]
}

function runFfprobe(
  ffprobeBin: string,
  mediaPath: string
): Partial<MediaAssetRecord> | null {
  try {
    const out = execFileSync(
      ffprobeBin,
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', mediaPath],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }
    )
    const parsed = JSON.parse(out) as Record<string, any>
    const rawStreams: any[] = Array.isArray(parsed.streams) ? parsed.streams : []
    const streams: MediaStreamMetadata[] = rawStreams.map((s) => {
      const pixFmt = typeof s.pix_fmt === 'string' ? s.pix_fmt : undefined
      const hasAlpha = pixFmt ? /rgba|yuva|argb|bgra|gbrap|ya/i.test(pixFmt) : undefined
      const dur = s.duration ? Number(s.duration) : undefined
      return {
        codecType: String(s.codec_type ?? 'unknown'),
        ...(typeof s.codec_name === 'string' ? { codecName: s.codec_name } : {}),
        ...(typeof s.width === 'number' ? { width: s.width } : {}),
        ...(typeof s.height === 'number' ? { height: s.height } : {}),
        ...(pixFmt ? { pixFmt } : {}),
        ...(hasAlpha !== undefined ? { hasAlpha } : {}),
        ...(dur && Number.isFinite(dur) ? { durationSec: dur } : {})
      }
    })

    const videoStream = streams.find((s) => s.codecType === 'video')
    const hasAudio = streams.some((s) => s.codecType === 'audio')
    const formatDur = parsed.format?.duration ? Number(parsed.format.duration) : undefined
    const durationSec =
      formatDur && Number.isFinite(formatDur) ? formatDur : videoStream?.durationSec

    return {
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(videoStream?.width !== undefined ? { width: videoStream.width } : {}),
      ...(videoStream?.height !== undefined ? { height: videoStream.height } : {}),
      hasAudio,
      ...(videoStream?.hasAlpha !== undefined ? { hasAlpha: videoStream.hasAlpha } : {}),
      streams
    }
  } catch {
    return null
  }
}

function extractVideoKeyframes(params: {
  ffmpegBin: string
  videoPath: string
  outDir: string
  taskDir: string
  durationSec?: number
  maxFrames: number
}): string[] {
  fs.mkdirSync(params.outDir, { recursive: true })
  const fpsExpr =
    params.durationSec && params.durationSec > 0
      ? `fps=${Math.max(0.2, Math.min(4, params.maxFrames / params.durationSec)).toFixed(3)}`
      : 'fps=1'

  const outPattern = path.join(params.outDir, 'frame-%03d.png')
  try {
    execFileSync(
      params.ffmpegBin,
      [
        '-y',
        '-v',
        'error',
        '-i',
        params.videoPath,
        '-vf',
        fpsExpr,
        '-frames:v',
        String(params.maxFrames),
        outPattern
      ],
      { stdio: ['ignore', 'ignore', 'ignore'], timeout: 20_000 }
    )
  } catch {
    return []
  }

  return fs
    .readdirSync(params.outDir)
    .filter((f) => f.endsWith('.png'))
    .sort()
    .map((f) => path.relative(params.taskDir, path.join(params.outDir, f)).split(path.sep).join('/'))
}
