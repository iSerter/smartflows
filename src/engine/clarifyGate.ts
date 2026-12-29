import path from 'node:path'
import { ClarificationsArtifactSchema, type TaskManifest } from '../schemas/artifacts'
import { readJsonIfExists, sha256FileIfExists } from './utils'

/**
 * Returns true if Clarify has already run for the current brief and every
 * question has a non-empty answer.
 */
export function isClarifyAnsweredForCurrentBrief(
  taskDir: string,
  manifest: TaskManifest
): boolean {
  if (!manifest.clarifications) return false
  const existingClar = readJsonIfExists(
    path.join(taskDir, manifest.clarifications.path),
    ClarificationsArtifactSchema
  )
  if (!existingClar) return false
  const currentBriefSha =
    sha256FileIfExists(path.join(taskDir, manifest.brief.path)) ?? manifest.brief.sha256
  return (
    existingClar.briefSha256 === currentBriefSha &&
    existingClar.questions.every((q) => Boolean(q.answer && q.answer.trim()))
  )
}
