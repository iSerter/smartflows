import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FakeGhTransport } from './ghTransport'
import { parseGithubRemoteUrl, resolveDefaultBranch, resolveRepoCoords } from './repoCoords'

describe('repoCoords', () => {
  it('parses SSH, ssh://, and HTTPS github.com URLs with or without .git', () => {
    expect(parseGithubRemoteUrl('git@github.com:iSerter/smartflows.git')).toEqual({
      owner: 'iSerter',
      name: 'smartflows',
      fullName: 'iSerter/smartflows'
    })
    expect(parseGithubRemoteUrl('git@github.com:iSerter/smartflows')).toEqual({
      owner: 'iSerter',
      name: 'smartflows',
      fullName: 'iSerter/smartflows'
    })
    expect(parseGithubRemoteUrl('ssh://git@github.com/iSerter/smartflows.git')).toEqual({
      owner: 'iSerter',
      name: 'smartflows',
      fullName: 'iSerter/smartflows'
    })
    expect(parseGithubRemoteUrl('https://github.com/iSerter/smartflows.git')).toEqual({
      owner: 'iSerter',
      name: 'smartflows',
      fullName: 'iSerter/smartflows'
    })
    expect(parseGithubRemoteUrl('https://github.com/iSerter/smartflows')).toEqual({
      owner: 'iSerter',
      name: 'smartflows',
      fullName: 'iSerter/smartflows'
    })
  })

  it('rejects non-github.com hosts', () => {
    expect(parseGithubRemoteUrl('git@gitlab.com:org/repo.git')).toBeNull()
    expect(parseGithubRemoteUrl('https://gitlab.com/org/repo.git')).toBeNull()
    expect(parseGithubRemoteUrl('https://bitbucket.org/org/repo.git')).toBeNull()
  })

  it('resolves from explicit config or local git remote without network', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-coords-'))
    try {
      execFileSync('git', ['init'], { cwd: tmp, stdio: 'ignore' })
      execFileSync('git', ['remote', 'add', 'origin', 'git@github.com:acme/widget.git'], {
        cwd: tmp,
        stdio: 'ignore'
      })

      expect(
        resolveRepoCoords({ repoRoot: tmp, config: { github: { repo: null, remote: 'origin' } } })
      ).toEqual({ owner: 'acme', name: 'widget', fullName: 'acme/widget' })

      expect(
        resolveRepoCoords({
          repoRoot: tmp,
          config: { github: { repo: 'override/app', remote: 'origin' } }
        })
      ).toEqual({ owner: 'override', name: 'app', fullName: 'override/app' })
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('resolves default branch via transport', async () => {
    const fake = new FakeGhTransport({ defaultBranch: 'trunk' })
    const branch = await resolveDefaultBranch(fake, {
      owner: 'acme',
      name: 'widget',
      fullName: 'acme/widget'
    })
    expect(branch).toBe('trunk')
  })
})
