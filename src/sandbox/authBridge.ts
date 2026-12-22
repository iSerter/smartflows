import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CliProviderId } from '@iserter/cli-agents'
import { GuestCredentialsSchema, type GuestCredentials } from './protocol'
import {
  SecretPayload,
  type CredentialBridge,
  type CredentialRequest,
  type CredentialResult,
  type SandboxedProviderId
} from './types'

/**
 * Status of the `staged-credentials` rows in docs/dev-guide/sandbox-assumptions.json.
 * That report is not packaged, so update this constant with it; a test compares them.
 */
export const STAGED_CREDENTIALS_STATUS: Readonly<
  Record<SandboxedProviderId, 'confirmed' | 'unverified' | 'failed'>
> = {
  'claude-code': 'unverified',
  antigravity: 'unverified',
  codex: 'unverified',
  opencode: 'unverified'
}

/**
 * Host variables that may be copied into a guest. Deliberately without `XDG_*`,
 * `CODEX_HOME` and `SSH_AUTH_SOCK`: they point at the user's real logins.
 */
export const GUEST_ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'COLORTERM',
  'TMPDIR',
  'TZ'
]

/** Set by the guest runner from the request's `proxyUrl`. Never copied from the host. */
export const GUEST_PROXY_ENV_KEYS: readonly string[] = ['HTTPS_PROXY', 'https_proxy']

/** The only variables a credential payload may set, for the vendor CLI process alone. */
export const GUEST_CREDENTIAL_ENV_KEYS: readonly string[] = ['CLAUDE_CODE_OAUTH_TOKEN']

/** Applied on the host and again in the guest. Unknown names are dropped. */
export function filterGuestEnv(
  base: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of GUEST_ENV_ALLOWLIST) {
    const value = base[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

/*
 * Token refresh hosts (`auth.openai.com`, `platform.claude.com`) are left out on
 * purpose: a guest must not be able to rotate the host's login.
 */
const CLAUDE_HOSTS = ['api.anthropic.com']
const CHATGPT_HOSTS = ['chatgpt.com']
/** OpenCode 2 reads its model catalogue from here, as the offline Docker probe showed. */
const OPENCODE_CATALOG_HOST = 'models.opencode.ai'
const OPENCODE_HOSTS: Readonly<Record<string, readonly string[]>> = {
  opencode: ['opencode.ai'],
  'opencode-go': ['opencode.ai'],
  // Not api.github.com, which would let guest code use the token against the whole GitHub API.
  'github-copilot': ['*.githubcopilot.com'],
  openai: CHATGPT_HOSTS,
  anthropic: CLAUDE_HOSTS
}

const MAX_CREDENTIAL_BYTES = 1024 * 1024
/** Vendor CLIs treat a token as expired some minutes early, and here cannot refresh it. */
const EXPIRY_MARGIN_MS = 5 * 60_000

type Unavailable = Extract<CredentialResult, { available: false }>
type JsonObject = Record<string, unknown>

class CredentialError extends Error {
  constructor(
    readonly reason: Unavailable['reason'],
    readonly detail: string,
    readonly remediation: string
  ) {
    super(detail)
    this.name = 'CredentialError'
  }
}

export interface CredentialBridgeOptions {
  homeDir?: string
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  now?: () => number
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function jwtExpiryMs(token: string): number | null {
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf-8')
    )
    return isObject(claims) && typeof claims.exp === 'number' ? claims.exp * 1000 : null
  } catch {
    return null
  }
}

function jsonFile(guestPath: string, value: unknown): GuestCredentials['files'][number] {
  return {
    path: guestPath,
    contentBase64: Buffer.from(JSON.stringify(value), 'utf-8').toString('base64')
  }
}

function splitOpenCodeModel(model: string): { prefix: string; free: boolean } | null {
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) return null
  const prefix = model.slice(0, slash).toLowerCase()
  return { prefix, free: prefix === 'opencode' && model.toLowerCase().endsWith('-free') }
}

/**
 * Reads one JSON file that must live inside `dir`. Errors never quote file content;
 * in particular, `JSON.parse` messages do and must not escape.
 */
function readCredentialFile(dir: string, name: string, login: string): JsonObject {
  const file = path.join(dir, name)
  const missing = (): CredentialError =>
    new CredentialError('missing', `No login file at ${file}.`, login)
  const unsafe = (why: string): CredentialError =>
    new CredentialError('unsafe-file', `Refusing ${file}: ${why}.`, `Replace it with a regular file. ${login}`)

  if (!path.isAbsolute(dir)) throw unsafe('its directory is not an absolute path')

  let resolved: string
  let root: string
  try {
    root = fs.realpathSync(dir)
    resolved = fs.realpathSync(file)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'ENOTDIR') throw missing()
    throw unsafe(`it cannot be resolved (${code ?? 'unknown error'})`)
  }
  const relative = path.relative(root, resolved)
  if (relative === '' || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) {
    throw unsafe('it links outside its directory')
  }

  let text: string
  let fd: number | null = null
  try {
    // O_NONBLOCK keeps a planted FIFO from hanging the open.
    fd = fs.openSync(
      resolved,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    )
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw unsafe('it is not a regular file')
    if (stat.size > MAX_CREDENTIAL_BYTES) throw unsafe('it is too large to be a login file')
    text = fs.readFileSync(fd, 'utf-8')
  } catch (err) {
    if (err instanceof CredentialError) throw err
    throw unsafe(`it cannot be read (${(err as NodeJS.ErrnoException).code ?? 'unknown error'})`)
  } finally {
    if (fd !== null) fs.closeSync(fd)
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  if (!isObject(parsed)) {
    throw new CredentialError('missing', `${file} is not a valid login file.`, login)
  }
  return parsed
}

export function createCredentialBridge(opts: CredentialBridgeOptions = {}): CredentialBridge {
  const homeDir = opts.homeDir ?? os.homedir()
  const env = opts.env ?? process.env
  const platform = opts.platform ?? process.platform
  const now = opts.now ?? Date.now

  const requireLifetime = (expiresAt: number, req: CredentialRequest, login: string): void => {
    const remaining = expiresAt - now()
    if (remaining >= req.stepTimeoutMs + EXPIRY_MARGIN_MS) return
    throw new CredentialError(
      'expired',
      remaining > 0
        ? `The ${req.provider} login expires in ${Math.floor(remaining / 60_000)} min, too soon for this step.`
        : `The ${req.provider} login has expired.`,
      `${login} A shorter step timeout also helps if the login is still valid.`
    )
  }

  const claudeFromEnv = (): GuestCredentials => {
    const setup =
      'Run `claude setup-token` and export the result as CLAUDE_CODE_OAUTH_TOKEN before starting SmartFlows.'
    const token = env.CLAUDE_CODE_OAUTH_TOKEN?.trim()
    if (!token) {
      throw new CredentialError(
        'missing',
        'On macOS the Claude Code login lives in the Keychain, which SmartFlows never reads.',
        setup
      )
    }
    assertClaudeOAuthToken(token, 'CLAUDE_CODE_OAUTH_TOKEN', setup)
    return { files: [], env: { CLAUDE_CODE_OAUTH_TOKEN: token } }
  }

  const claudeFromFile = (req: CredentialRequest): GuestCredentials => {
    const login = 'Run `claude` on the host and sign in with your subscription.'
    const file = readCredentialFile(path.join(homeDir, '.claude'), '.credentials.json', login)
    const oauth = file.claudeAiOauth
    if (!isObject(oauth) || !nonEmptyString(oauth.accessToken)) {
      throw new CredentialError('missing', 'The Claude Code login file has no subscription login.', login)
    }
    assertClaudeOAuthToken(oauth.accessToken, 'The Claude Code login file', login)
    if (typeof oauth.expiresAt === 'number') requireLifetime(oauth.expiresAt, req, login)
    // The CLI itself runs without a refresh token when it logs in from
    // CLAUDE_CODE_OAUTH_TOKEN, so it is dropped. So are MCP logins kept in the same file.
    const { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier } = oauth
    return {
      files: [
        jsonFile('.claude/.credentials.json', {
          claudeAiOauth: { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier }
        })
      ],
      env: {}
    }
  }

  const codex = (req: CredentialRequest): GuestCredentials => {
    const login =
      'Run `codex login` with your ChatGPT subscription, with `cli_auth_credentials_store = "file"` if Codex uses the keyring.'
    const file = readCredentialFile(env.CODEX_HOME || path.join(homeDir, '.codex'), 'auth.json', login)
    if (nonEmptyString(file.OPENAI_API_KEY) || /api[_-]?key/i.test(String(file.auth_mode ?? ''))) {
      throw new CredentialError(
        'api-key',
        'The Codex login file holds an API key, and SmartFlows only uses subscriptions.',
        'Run `codex logout`, then `codex login` with your ChatGPT subscription.'
      )
    }
    const { tokens } = file
    if (!isObject(tokens) || !nonEmptyString(tokens.access_token)) {
      throw new CredentialError('missing', 'The Codex login file has no ChatGPT login.', login)
    }
    const expiry = jwtExpiryMs(tokens.access_token)
    if (expiry !== null) requireLifetime(expiry, req, login)
    return {
      files: [
        jsonFile('.codex/auth.json', {
          ...(nonEmptyString(file.auth_mode) ? { auth_mode: file.auth_mode } : {}),
          OPENAI_API_KEY: null,
          tokens: {
            id_token: tokens.id_token,
            access_token: tokens.access_token,
            // Codex rotates this token on use, which would log the host out. Its file format
            // requires the field, hence an empty value. Whether the CLI accepts that is
            // unverified; if not, the login fails in the guest and the host stays safe.
            refresh_token: '',
            account_id: tokens.account_id
          },
          // Codex also refreshes when this is some days old, which cannot work here.
          last_refresh: new Date(now()).toISOString()
        })
      ],
      env: {}
    }
  }

  const openCode = (req: CredentialRequest): GuestCredentials => {
    const model = splitOpenCodeModel(req.model)
    if (!model || !Object.hasOwn(OPENCODE_HOSTS, model.prefix)) {
      throw new CredentialError(
        'unsupported',
        `The OpenCode model '${req.model}' does not name a provider that can run in a sandbox.`,
        `Use '<provider>/<model>' with one of: ${Object.keys(OPENCODE_HOSTS).join(', ')}.`
      )
    }
    if (model.free) return { files: [], env: {} }

    const { prefix } = model
    const login = `Run \`opencode auth login\` and sign in to '${prefix}' with a subscription.`
    const apiKey = (): CredentialError =>
      new CredentialError(
        'api-key',
        `OpenCode uses a pay-per-token API key for '${prefix}', and SmartFlows only uses subscriptions.`,
        login
      )
    // Zen models without the `-free` suffix are billed per token.
    if (prefix === 'opencode') throw apiKey()

    const dataHome = env.XDG_DATA_HOME || path.join(homeDir, '.local', 'share')
    const file = readCredentialFile(path.join(dataHome, 'opencode'), 'auth.json', login)
    const entry = Object.hasOwn(file, prefix) ? file[prefix] : undefined
    if (!isObject(entry)) {
      throw new CredentialError('missing', `OpenCode has no login for '${prefix}'.`, login)
    }

    let staged: JsonObject
    if (entry.type === 'api') {
      // OpenCode Go is a flat-rate plan, although its login is stored as a key.
      if (prefix !== 'opencode-go') throw apiKey()
      if (!nonEmptyString(entry.key)) {
        throw new CredentialError('missing', `The OpenCode login for '${prefix}' is empty.`, login)
      }
      staged = { type: 'api', key: entry.key }
    } else if (entry.type === 'oauth' && prefix === 'github-copilot') {
      if (nonEmptyString(entry.enterpriseUrl)) {
        throw new CredentialError(
          'unsupported',
          'GitHub Copilot on an enterprise domain has no known sandbox endpoints.',
          'Choose another agent for this step.'
        )
      }
      if (!nonEmptyString(entry.refresh)) {
        throw new CredentialError('missing', `The OpenCode login for '${prefix}' is empty.`, login)
      }
      // Here `refresh` is the long-lived GitHub token that OpenCode sends with every request.
      // It must stay, does not rotate, and has no useful expiry.
      staged = { type: 'oauth', refresh: entry.refresh, access: entry.access, expires: entry.expires }
    } else if (entry.type === 'oauth') {
      if (!nonEmptyString(entry.access)) {
        throw new CredentialError('missing', `The OpenCode login for '${prefix}' is empty.`, login)
      }
      // Without a known expiry OpenCode would try to refresh at once.
      requireLifetime(typeof entry.expires === 'number' ? entry.expires : 0, req, login)
      staged = {
        type: 'oauth',
        // Rotates on use, as for Codex. The field itself is required.
        refresh: '',
        access: entry.access,
        expires: entry.expires,
        ...(nonEmptyString(entry.accountId) ? { accountId: entry.accountId } : {})
      }
    } else {
      throw new CredentialError(
        'unsupported',
        `The OpenCode login for '${prefix}' has an unknown type.`,
        login
      )
    }
    return { files: [jsonFile('.local/share/opencode/auth.json', { [prefix]: staged })], env: {} }
  }

  const collect = (req: CredentialRequest): GuestCredentials => {
    if (req.provider === 'fake' || STAGED_CREDENTIALS_STATUS[req.provider] === 'failed') {
      throw new CredentialError(
        'unsupported',
        `The ${req.provider} login cannot be used in a sandbox.`,
        'Choose another agent for this step.'
      )
    }
    switch (req.provider) {
      case 'claude-code':
        if (platform === 'darwin') return claudeFromEnv()
        if (platform === 'linux') return claudeFromFile(req)
        throw new CredentialError(
          'unsupported',
          `The Claude Code login cannot be staged on '${platform}'.`,
          'Run SmartFlows on macOS or Linux.'
        )
      case 'codex':
        return codex(req)
      case 'opencode':
        return openCode(req)
      case 'antigravity':
        // Confirming its row also means adding the exact files here, so there is no
        // path that stages a guess.
        throw new CredentialError(
          'unsupported',
          'The files that hold the Antigravity login are not confirmed, so it cannot run in a sandbox.',
          'Choose Claude Code, Codex or OpenCode for this step.'
        )
    }
  }

  const stage = async (req: CredentialRequest): Promise<CredentialResult> => {
    try {
      const credentials = GuestCredentialsSchema.parse(collect(req))
      const unverified =
        req.provider !== 'fake' && STAGED_CREDENTIALS_STATUS[req.provider] !== 'confirmed'
      return {
        available: true,
        payload: new SecretPayload(JSON.stringify(credentials)),
        ...(unverified ? { unverified: true } : {})
      }
    } catch (err) {
      if (err instanceof CredentialError) {
        const { reason, detail, remediation } = err
        return { available: false, reason, detail, remediation }
      }
      // An unexpected error could quote a secret, so its text is dropped.
      return {
        available: false,
        reason: 'unsupported',
        detail: `The ${req.provider} login could not be prepared.`,
        remediation: 'Sign in again with the vendor CLI on the host.'
      }
    }
  }

  return {
    stage,
    // Nothing is cached, so a login renewed on the host is picked up.
    restage: stage,
    allowedHosts
  }
}

function assertClaudeOAuthToken(token: string, source: string, remediation: string): void {
  if (token.startsWith('sk-ant-') && !token.startsWith('sk-ant-oat')) {
    throw new CredentialError(
      'api-key',
      `${source} holds an API key, and SmartFlows only uses subscriptions.`,
      remediation
    )
  }
  if (!/^[\x21-\x7e]+$/.test(token)) {
    throw new CredentialError('missing', `${source} does not hold a valid token.`, remediation)
  }
}

/** Empty when the provider cannot run in a sandbox; `SandboxRegistry` refuses an empty list. */
export function allowedHosts(provider: CliProviderId, model: string): string[] {
  switch (provider) {
    case 'claude-code':
      return [...CLAUDE_HOSTS]
    case 'codex':
      return [...CHATGPT_HOSTS]
    case 'opencode': {
      const prefix = splitOpenCodeModel(model)?.prefix
      if (!prefix || !Object.hasOwn(OPENCODE_HOSTS, prefix)) return []
      return [...OPENCODE_HOSTS[prefix]!, OPENCODE_CATALOG_HOST]
    }
    case 'antigravity':
    case 'fake':
      return []
  }
}
