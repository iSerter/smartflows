import React, { useEffect, useState } from 'react'
import { CopyButton } from '../../ui'

interface HighlightToken {
  content: string
  htmlStyle?: Record<string, string> | string
}

type LangLoader = () => Promise<any>

const LANG_ALIASES: Record<string, string> = {
  ts: 'typescript',
  typescript: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  javascript: 'javascript',
  jsx: 'tsx',
  json: 'json',
  jsonc: 'json',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  bash: 'bash',
  diff: 'diff',
  patch: 'diff',
  yml: 'yaml',
  yaml: 'yaml',
  md: 'markdown',
  markdown: 'markdown',
  css: 'css',
  html: 'html',
  xml: 'html',
  py: 'python',
  python: 'python',
  go: 'go',
  rs: 'rust',
  rust: 'rust',
  sql: 'sql'
}

const LANG_LOADERS: Record<string, LangLoader> = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  sql: () => import('shiki/langs/sql.mjs')
}

let highlighterPromise: Promise<any> | null = null
const loadedLangs = new Set<string>()
const loadingLangPromises = new Map<string, Promise<void>>()

async function getHighlighter(): Promise<any> {
  if (!highlighterPromise) {
    highlighterPromise = (async () => {
      const [{ createHighlighterCore }, { createJavaScriptRegexEngine }, lightTheme, darkTheme] =
        await Promise.all([
          import('shiki/core'),
          import('shiki/engine/javascript'),
          import('shiki/themes/github-light.mjs'),
          import('shiki/themes/github-dark-dimmed.mjs')
        ])
      return createHighlighterCore({
        themes: [lightTheme.default, darkTheme.default],
        langs: [],
        engine: createJavaScriptRegexEngine()
      })
    })()
  }
  return highlighterPromise
}

async function ensureLanguageLoaded(highlighter: any, lang: string): Promise<boolean> {
  if (loadedLangs.has(lang)) return true
  const loader = LANG_LOADERS[lang]
  if (!loader) return false
  let pending = loadingLangPromises.get(lang)
  if (!pending) {
    pending = (async () => {
      const mod = await loader()
      await highlighter.loadLanguage(mod.default)
      loadedLangs.add(lang)
    })()
    loadingLangPromises.set(lang, pending)
  }
  await pending
  return true
}

function parseStyleRecord(style: Record<string, string> | string | undefined): React.CSSProperties | undefined {
  if (!style) return undefined
  if (typeof style === 'object') {
    return style as React.CSSProperties
  }
  const out: Record<string, string> = {}
  for (const decl of style.split(';')) {
    const idx = decl.indexOf(':')
    if (idx <= 0) continue
    const k = decl.slice(0, idx).trim()
    const v = decl.slice(idx + 1).trim()
    if (k && v) out[k] = v
  }
  return out as React.CSSProperties
}

export function CodeBlock({
  code,
  language
}: {
  code: string
  language?: string
}) {
  const normalizedLang = language ? LANG_ALIASES[language.toLowerCase()] : undefined
  const [tokenLines, setTokenLines] = useState<HighlightToken[][] | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!normalizedLang || code.length > 60_000) {
      setTokenLines(null)
      return
    }

    void (async () => {
      try {
        const hl = await getHighlighter()
        const ok = await ensureLanguageLoaded(hl, normalizedLang)
        if (!ok || cancelled) return
        const result = hl.codeToTokens(code, {
          lang: normalizedLang,
          themes: {
            light: 'github-light',
            dark: 'github-dark-dimmed'
          },
          defaultColor: false
        })
        if (!cancelled) {
          setTokenLines(result.tokens as HighlightToken[][])
        }
      } catch {
        if (!cancelled) setTokenLines(null)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [code, normalizedLang])

  return (
    <div className="group relative my-3 overflow-hidden rounded-xl border border-hairline bg-code-bg">
      <div className="flex items-center justify-between border-b border-hairline px-3 py-1.5 text-[11px] text-fg-muted">
        <span className="font-mono">{language || 'text'}</span>
        <CopyButton value={code} label="Copy" />
      </div>
      <pre className="!my-0 !border-0 !rounded-none !bg-transparent overflow-x-auto p-3.5 font-mono text-xs leading-relaxed text-code-fg">
        <code>
          {tokenLines
            ? tokenLines.map((line, li) => (
                <React.Fragment key={li}>
                  {line.map((tok, ti) => (
                    <span
                      key={ti}
                      className="sf-shiki-token"
                      style={parseStyleRecord(tok.htmlStyle)}
                    >
                      {tok.content}
                    </span>
                  ))}
                  {li < tokenLines.length - 1 ? '\n' : null}
                </React.Fragment>
              ))
            : code}
        </code>
      </pre>
    </div>
  )
}
