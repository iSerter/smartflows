import { describe, expect, it, vi } from 'vitest'
import { isBootstrapTokenHash, runBootstrapSession } from './bootstrap'

describe('isBootstrapTokenHash', () => {
  it('matches 64-char hex bootstrap token', () => {
    const hex64 = 'a'.repeat(64)
    expect(isBootstrapTokenHash(`#token=${hex64}`)).toBe(hex64)
  })

  it('matches 32+ char custom non-hex server token', () => {
    const custom = 'custom_server-token.With_36_Chars_OK!'
    expect(isBootstrapTokenHash(`#token=${custom}`)).toBe(custom)
  })

  it('never matches deep-link routes containing token= in query params', () => {
    expect(isBootstrapTokenHash('#/p/x/t/y?h=token=1')).toBeNull()
    expect(isBootstrapTokenHash(`#/p/x/t/y?h=token=${'a'.repeat(64)}`)).toBeNull()
  })

  it('rejects short, trailing-param, or prefixed hashes', () => {
    expect(isBootstrapTokenHash('#token=short')).toBeNull()
    expect(isBootstrapTokenHash(`#token=${'a'.repeat(40)}&x=1`)).toBeNull()
    expect(isBootstrapTokenHash(`#foo=token=${'a'.repeat(40)}`)).toBeNull()
    expect(isBootstrapTokenHash('')).toBeNull()
  })

  it('scrubs hash before loginWithToken in runBootstrapSession', async () => {
    const order: string[] = []
    const token = 'b'.repeat(64)
    const res = await runBootstrapSession({
      getHash: () => `#token=${token}`,
      replaceHashToRoot: () => order.push('scrub'),
      loginWithToken: async (t) => {
        order.push(`login:${t}`)
      },
      getSessionStatus: async () => ({ authenticated: true, defaultProjectId: 'p1' })
    })
    expect(order).toEqual(['scrub', `login:${token}`])
    expect(res).toEqual({ authenticated: true, defaultProjectId: 'p1' })
  })
})
