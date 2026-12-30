import { AGENT_SETTINGS_GLOBS } from './contracts'
import { matchPathGlob } from './diffAudit'

const BRACES = /\{([^{}]*,[^{}]*)\}/

function expandBraces(pattern: string): string[] {
  const group = BRACES.exec(pattern)
  if (!group) return [pattern]
  const before = pattern.slice(0, group.index)
  const after = pattern.slice(group.index + group[0].length)
  return group[1]!.split(',').flatMap((part) => expandBraces(before + part + after))
}

/**
 * The owned patterns that point at agent settings. A pattern counts when it names a
 * settings folder or file, so a broad one such as `src/**` does not, although a
 * settings folder could appear below it.
 */
export function findAgentSettingsPaths(ownedPaths: readonly string[]): string[] {
  return ownedPaths.filter((owned) =>
    expandBraces(owned).some((alternative) => {
      // The pattern is matched as if it were a path: its wildcards stay ordinary text.
      const path = alternative.endsWith('/') ? `${alternative}**` : alternative
      const candidates = [path, path.replace(/^(?:\.\/|\*\*\/)+/, '')]
      return AGENT_SETTINGS_GLOBS.some((glob) => candidates.some((c) => matchPathGlob(glob, c)))
    })
  )
}
