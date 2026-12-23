import type { SubtaskNode } from '../../schemas/artifacts'
import type { ImplementationConfig } from '../../schemas/config'
import { buildSubtaskSpecHashInput } from '../../schemas/implementation'
import { sha256Text } from '../utils'

export function computeSubtaskSpecSha256(node: SubtaskNode): string {
  return sha256Text(buildSubtaskSpecHashInput(node))
}

/**
 * Hash of the settings that can change a deterministic check result. Review passes
 * and concurrency are excluded, so editing them does not invalidate green checks.
 */
export function computeGateConfigHash(config: ImplementationConfig): string {
  return sha256Text(
    JSON.stringify([
      config.checks,
      config.worktreeSetupCmd,
      config.setup.cacheKeyFiles,
      config.setup.cachePaths,
      config.setup.lockfileCmd,
      config.sandbox.image
    ])
  )
}
