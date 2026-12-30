import fs from 'node:fs'
import { HardenedGit } from '../gitPlumbing'
import { createEngineAt, createGuestDriver } from './engineKit'

/**
 * Runs `implement` and kills its own process, without any cleanup, at one named point:
 * `build`, `checkpoint`, `commit`, `ref`, `record:<file name prefix>` or
 * `before:<file name prefix>`. With `mode`, it runs a clean-up of `src/T01.ts`.
 */
const [repo, homeDir, slug, killAt, mode] = process.argv.slice(2) as [
  string, string, string, string, ('cleanup' | 'cleanup-noop')?
]

const die = (point: string): void => {
  if (point !== killAt) return
  process.kill(process.pid, 'SIGKILL')
  // The signal ends the process before this loop does anything useful.
  while (true);
}

const git = HardenedGit.prototype
const { createCheckpoint, commitTree, updateRef } = git
git.createCheckpoint = async function (...args) {
  const result = await createCheckpoint.apply(this, args)
  die('checkpoint')
  return result
}
git.commitTree = async function (...args) {
  const result = await commitTree.apply(this, args)
  if (args[0].trailers) die('commit')
  return result
}
git.updateRef = async function (...args) {
  const result = await updateRef.apply(this, args)
  // The first update of a local branch only creates it.
  if (args[0].startsWith('refs/heads/') && args[2] !== null) die('ref')
  return result
}
const { linkSync } = fs
fs.linkSync = (from, to) => {
  const name = /([a-z]+)-\d+\.json$/.exec(String(to))?.[1]
  if (name) die(`before:${name}`)
  linkSync(from, to)
  if (name) die(`record:${name}`)
}

const driver = createGuestDriver(
  {
    build: ({ scopeId, write }) => {
      if (mode === 'cleanup') write('src/T01.ts', 'cleaned\n')
      else if (!mode) write(`src/${scopeId}.ts`, `${scopeId}\n`)
      die('build')
      return mode === 'cleanup-noop' ? { noChangeReason: 'Already resolved.' } : undefined
    }
  },
  []
)
const result = await createEngineAt({ repo, homeDir }, driver).engine.runImplement({
  slug,
  ...(mode ? { cleanup: true } : {})
})
console.log(`finished: ${result.outcome}`)
