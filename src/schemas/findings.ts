import { z } from 'zod'

export const FindingSeveritySchema = z.enum([
  'BLOCKER',
  'MAJOR',
  'MODERATE',
  'MINOR'
])
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>

/**
 * Phase 1 plan anchor vs. Phase 3 code location anchor (§5.2 seam #1).
 */
export const PlanSectionAnchorSchema = z.object({
  kind: z.literal('plan_section'),
  targetId: z.string().min(1),
  heading: z.string().optional()
})

export const CodeLocationAnchorSchema = z.object({
  kind: z.literal('code_location'),
  file: z.string().min(1),
  startLine: z.number().int().min(1).optional(),
  endLine: z.number().int().min(1).optional()
})

export const FindingAnchorSchema = z.discriminatedUnion('kind', [
  PlanSectionAnchorSchema,
  CodeLocationAnchorSchema
])
export type FindingAnchor = z.infer<typeof FindingAnchorSchema>

export const FindingSchema = z.object({
  id: z.string().min(1),
  category: z.string().min(1),
  severity: FindingSeveritySchema,
  title: z.string().min(1),
  evidence: z.string().min(1),
  suggestedFix: z.string().min(1),
  reopensFindingId: z.string().min(1).optional(),
  anchor: FindingAnchorSchema
})
export type Finding = z.infer<typeof FindingSchema>

export const MustAdoptIdeaSchema = z.object({
  id: z.string().min(1),
  sourceSuggestionId: z.string().min(1),
  title: z.string().min(1),
  rationale: z.string().min(1),
  targetHeadingHint: z.string().optional()
})
export type MustAdoptIdea = z.infer<typeof MustAdoptIdeaSchema>

export const FactCheckItemSchema = z.object({
  claim: z.string().min(1),
  verdict: z.enum(['verified', 'incorrect', 'unverified']),
  evidence: z.string().min(1)
})
export type FactCheckItem = z.infer<typeof FactCheckItemSchema>

export const DesignForkSchema = z.object({
  topic: z.string().min(1),
  competingPositions: z.array(
    z.object({
      suggestionId: z.string().min(1),
      approach: z.string().min(1)
    })
  ),
  recommendation: z.string().min(1)
})
export type DesignFork = z.infer<typeof DesignForkSchema>
