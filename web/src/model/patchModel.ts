export interface PatchFile {
  path: string
  /** Set when the file was renamed or copied. */
  previousPath?: string
  change: 'added' | 'deleted' | 'modified' | 'renamed'
  /** No line diff, such as for a binary file or a change of the file mode only. */
  withoutLines: boolean
  oldText: string
  newText: string
}

const OMITTED_LINE = '⋯'

/** Git quotes names with special characters, for example `"a/caf\303\251"`. */
function readName(raw: string): string | undefined {
  // Git ends names that contain a space with a tab.
  const quoted = /^"(.*)"\t?$/.exec(raw)
  if (!quoted) {
    const name = raw.replace(/\t$/, '')
    return name === '/dev/null' ? undefined : name.replace(/^[ab]\//, '')
  }
  const escapes: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11 }
  const bytes: number[] = []
  const encoder = new TextEncoder()
  for (const [, octal, escaped, plain] of quoted[1]!.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gu)) {
    if (octal) bytes.push(parseInt(octal, 8))
    else if (escaped) bytes.push(escapes[escaped] ?? escaped.codePointAt(0)!)
    else bytes.push(...encoder.encode(plain))
  }
  return new TextDecoder().decode(new Uint8Array(bytes)).replace(/^[ab]\//, '')
}

/**
 * Turns a git patch into two texts per file, for `DiffView`. Lines the patch leaves out are
 * filled in on both sides, so line numbers match the real file.
 */
export function parsePatch(patch: string): PatchFile[] {
  const files: PatchFile[] = []
  let file: PatchFile | null = null
  let oldLines: string[] = []
  let newLines: string[] = []
  let left = { old: 0, new: 0 }

  const finish = (): void => {
    if (!file) return
    file.withoutLines = oldLines.length === 0 && newLines.length === 0
    file.oldText = oldLines.map((l) => `${l}\n`).join('')
    file.newText = newLines.map((l) => `${l}\n`).join('')
    files.push(file)
  }

  for (const line of patch.split('\n')) {
    if (left.old > 0 || left.new > 0) {
      const text = line.slice(1)
      if (line.startsWith('+')) {
        newLines.push(text)
        left.new--
        continue
      }
      if (line.startsWith('-')) {
        oldLines.push(text)
        left.old--
        continue
      }
      if (line.startsWith(' ')) {
        oldLines.push(text)
        newLines.push(text)
        left = { old: left.old - 1, new: left.new - 1 }
        continue
      }
      if (line.startsWith('\\')) continue
      // A cut patch can end in the middle of a hunk.
      left = { old: 0, new: 0 }
    }

    if (line.startsWith('diff --git ')) {
      finish()
      oldLines = []
      newLines = []
      // Equal names on both sides, unless a later line says otherwise.
      const names = line.slice('diff --git '.length)
      const half = names.slice(0, (names.length - 1) / 2)
      file = {
        path: readName(half) ?? names, change: 'modified', withoutLines: true, oldText: '', newText: ''
      }
      continue
    }
    if (!file) continue
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (hunk) {
      const [, oldStart, oldCount = '1', , newCount = '1'] = hunk
      // Git names the line before an empty side.
      const skipped = Number(oldStart) - (oldCount === '0' ? 0 : 1) - oldLines.length
      for (let i = 0; i < skipped; i++) {
        oldLines.push(OMITTED_LINE)
        newLines.push(OMITTED_LINE)
      }
      left = { old: Number(oldCount), new: Number(newCount) }
    } else if (line.startsWith('new file mode')) file.change = 'added'
    else if (line.startsWith('deleted file mode')) file.change = 'deleted'
    else if (line.startsWith('rename from ')) {
      file.change = 'renamed'
      file.previousPath = readName(line.slice('rename from '.length))
    } else if (line.startsWith('rename to ')) file.path = readName(line.slice('rename to '.length)) ?? file.path
    else if (line.startsWith('--- ') && file.change === 'deleted') file.path = readName(line.slice(4)) ?? file.path
    else if (line.startsWith('+++ ')) file.path = readName(line.slice(4)) ?? file.path
  }
  finish()
  return files
}
