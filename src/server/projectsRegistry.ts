import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  computeRepoId,
  getSmartFlowsHomeDir,
  readJsonIfExists,
  writeJsonAtomic
} from '../engine/utils'

export const ProjectEntrySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  path: z.string().min(1),
  addedAt: z.string()
})
export type ProjectEntry = z.infer<typeof ProjectEntrySchema>

export const ProjectsFileSchema = z.object({
  version: z.literal(1).default(1),
  projects: z.array(ProjectEntrySchema).default([])
})

export class ProjectsRegistry {
  private readonly filePath: string

  constructor(homeDir = getSmartFlowsHomeDir()) {
    fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 })
    this.filePath = path.join(homeDir, 'projects.json')
  }

  list(): ProjectEntry[] {
    const data = readJsonIfExists(this.filePath, ProjectsFileSchema)
    return (data?.projects ?? []).filter((p) => fs.existsSync(p.path))
  }

  get(id: string): ProjectEntry | undefined {
    return this.list().find((p) => p.id === id)
  }

  register(repoPathInput: string, customName?: string): ProjectEntry {
    const resolved = path.resolve(repoPathInput)
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Project directory does not exist: ${resolved}`)
    }
    const id = computeRepoId(resolved)
    const current = readJsonIfExists(this.filePath, ProjectsFileSchema) ?? {
      version: 1 as const,
      projects: []
    }
    const existing = current.projects.find((p) => p.id === id || path.resolve(p.path) === resolved)
    if (existing) {
      if (customName && customName.trim()) {
        existing.name = customName.trim()
        writeJsonAtomic(this.filePath, current, 0o600)
      }
      return existing
    }

    const entry: ProjectEntry = {
      id,
      name: customName?.trim() || path.basename(resolved) || id,
      path: resolved,
      addedAt: new Date().toISOString()
    }
    current.projects.push(entry)
    writeJsonAtomic(this.filePath, current, 0o600)
    return entry
  }

  remove(id: string): boolean {
    const current = readJsonIfExists(this.filePath, ProjectsFileSchema)
    if (!current) return false
    const before = current.projects.length
    current.projects = current.projects.filter((p) => p.id !== id)
    if (current.projects.length === before) return false
    writeJsonAtomic(this.filePath, current, 0o600)
    return true
  }
}
