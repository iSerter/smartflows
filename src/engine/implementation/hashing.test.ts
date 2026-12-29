import { describe, expect, it } from 'vitest'
import { ImplementationConfigSchema, type ImplementationConfig } from '../../schemas/config'
import { BUILTIN_PRESETS } from '../../schemas/presets'
import { sha256Text } from '../utils'
import { computeFinalGateConfigHash, computeGateConfigHash } from './hashing'

const config: ImplementationConfig = ImplementationConfigSchema.parse({
  ...BUILTIN_PRESETS['plan-standard']!.implementation,
  checks: ['pnpm typecheck', 'pnpm test']
})
const withFinal = { ...config, finalChecks: ['pnpm test:browser'] }

describe('gate config hashes', () => {
  it('keeps the gate hash that existing records carry', () => {
    const pinned = 'b901d1676e0b2dc17981685daac20f2e6f47ac08abb1ef323a651111ffa74a60'
    expect(computeGateConfigHash(config)).toBe(pinned)
    expect(computeGateConfigHash(withFinal)).toBe(pinned)
  })

  it('equals the gate hash without final checks', () => {
    expect(computeFinalGateConfigHash(config)).toBe(computeGateConfigHash(config))
  })

  it('covers the final checks', () => {
    const gate = computeGateConfigHash(config)
    expect(computeFinalGateConfigHash(withFinal)).toBe(
      sha256Text(JSON.stringify([gate, ['pnpm test:browser']]))
    )
  })
})
