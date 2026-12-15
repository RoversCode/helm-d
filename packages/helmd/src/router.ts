// Plaintext knowledge router and tool registration for helm-d.
// Indexes packages/helmd/references/**/*.md on demand with bilingual (EN + ZH)
// search scoring and symlink-safe path containment.

import { readdir, readFile, stat } from 'node:fs/promises'
import { join, posix, relative, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { assertWithinRoot, packageRoot } from './seam.js'

export interface RefEntry {
  path: string
  domain: string
  title: string
  summary: string
  tags: string[]
  headings: string[]
  lines: number
}

interface IndexedRef {
  entry: RefEntry
  normPath: string
  compactPath: string
  pathWords: Set<string>
  normTitle: string
  compactTitle: string
  titleWords: Set<string>
  normTags: string[]
  compactTags: string[]
  tagWords: Set<string>
  normSummary: string
  compactSummary: string
  summaryWords: Set<string>
  headingsJoined: string
  compactHeadings: string
  headingWords: Set<string>
  normDomain: string
}

const DEFAULT_READ_LIMIT = 400
const MAX_READ_LIMIT = 600
const DEFAULT_SEARCH_LIMIT = 8
const DEFAULT_OVERVIEW_LIMIT = 20

const DOMAIN_ORDER = ['core', 'web', 'native', 'mobile', 'protocol', 'malware', 'ai-security']
const DOMAIN_ALIASES: Record<string, string> = {
  ai: 'ai-security',
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
  'how', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'this',
  'to', 'with',
])

const indexCache = new Map<string, IndexedRef[]>()

function defaultRefsRoot(): string {
  return resolve(packageRoot(import.meta.url), 'references')
}

function resolveRefsRoot(rootDir?: string): string {
  return rootDir ? resolve(rootDir) : defaultRefsRoot()
}

function splitLines(text: string): string[] {
  if (text.length === 0) return []
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
}

function unquoteYaml(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      try {
        return JSON.parse(trimmed) as string
      } catch {
        return trimmed.slice(1, -1)
      }
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replace(/''/g, "'")
    }
  }
  return trimmed
}

function parseInlineList(raw: string): string[] {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '')
  if (!inner.trim()) return []
  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
        current += ch + inner[i + 1]
        i++
      } else if (ch === quote) {
        current += ch
        quote = null
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
    } else if (ch === ',') {
      const cleaned = unquoteYaml(current)
      if (cleaned) items.push(cleaned)
      current = ''
    } else {
      current += ch
    }
  }
  const tail = unquoteYaml(current)
  if (tail) items.push(tail)
  return items
}

interface ParsedMarkdown {
  title: string
  domain: string
  summary: string
  tags: string[]
  headings: string[]
  lines: number
}

function parseMarkdown(relPath: string, raw: string): ParsedMarkdown {
  const lines = splitLines(raw)
  let bodyStart = 0
  let title = ''
  let domain = ''
  let summary = ''
  const tags: string[] = []

  if (lines[0]?.trim() === '---') {
    let fmEnd = -1
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') {
        fmEnd = i
        break
      }
    }
    if (fmEnd > 0) {
      bodyStart = fmEnd + 1
      let inTagsList = false
      for (let i = 1; i < fmEnd; i++) {
        const line = lines[i]
        if (inTagsList) {
          const item = line.match(/^\s*-\s+(.+)$/)
          if (item) {
            const val = unquoteYaml(item[1])
            if (val) tags.push(val)
            continue
          }
          if (line.trim() !== '') inTagsList = false
        }
        const kv = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/)
        if (!kv) continue
        const key = kv[1].toLowerCase()
        const val = kv[2].trim()
        if (key === 'title') title = unquoteYaml(val)
        else if (key === 'domain') domain = unquoteYaml(val)
        else if (key === 'summary') summary = unquoteYaml(val)
        else if (key === 'tags') {
          if (val.startsWith('[')) {
            tags.push(...parseInlineList(val))
          } else if (val === '') {
            inTagsList = true
          } else {
            tags.push(...val.split(',').map((s) => unquoteYaml(s)).filter(Boolean))
          }
        }
      }
    }
  }

  const headings: string[] = []
  let inCode = false
  for (let i = bodyStart; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (/^```/.test(trimmed)) {
      inCode = !inCode
      continue
    }
    if (inCode) continue
    const h = trimmed.match(/^(#{1,2})\s+(.+)$/)
    if (h) {
      const text = h[2].replace(/\s+#+\s*$/, '').trim()
      if (text) headings.push(text)
    }
  }

  const fallbackDomain = relPath.includes('/') ? relPath.split('/')[0] : 'core'
  const fallbackTitle = headings[0] ?? posix.basename(relPath, '.md')

  return {
    title: title || fallbackTitle,
    domain: domain || fallbackDomain,
    summary,
    tags,
    headings,
    lines: lines.length,
  }
}

function normalizeText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[-_./\\:()[\],&+!?'"`~|;]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function compactText(raw: string): string {
  return normalizeText(raw).replace(/\s+/g, '')
}

function extractTokens(norm: string): string[] {
  const matches = norm.match(/[a-z0-9]+|[\u4e00-\u9fff]+/g)
  return matches ? [...new Set(matches)] : []
}

function extractWordSet(norm: string): Set<string> {
  return new Set(extractTokens(norm))
}

function extractCjkBigrams(tokens: string[]): string[] {
  const bigrams: string[] = []
  const seen = new Set(tokens)
  for (const tok of tokens) {
    if (!/^[\u4e00-\u9fff]+$/.test(tok) || tok.length < 3) continue
    for (let i = 0; i <= tok.length - 2; i++) {
      const bg = tok.slice(i, i + 2)
      if (!seen.has(bg)) {
        seen.add(bg)
        bigrams.push(bg)
      }
    }
  }
  return bigrams
}

function isCjk(token: string): boolean {
  return /^[\u4e00-\u9fff]+$/.test(token)
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasPhraseMatch(normHaystack: string, normNeedle: string): boolean {
  if (!normNeedle || !normHaystack) return false
  if (!normHaystack.includes(normNeedle)) return false
  const startsAscii = /^[a-z0-9]/.test(normNeedle)
  const endsAscii = /[a-z0-9]$/.test(normNeedle)
  if (!startsAscii && !endsAscii) return true
  const left = startsAscii ? '(?<![a-z0-9])' : ''
  const right = endsAscii ? '(?![a-z0-9])' : ''
  return new RegExp(`${left}${escapeRegex(normNeedle)}${right}`).test(normHaystack)
}

function buildIndexedRef(entry: RefEntry): IndexedRef {
  const pathNoExt = entry.path.replace(/\.md$/i, '')
  const normPath = normalizeText(pathNoExt)
  const normTitle = normalizeText(entry.title)
  const normTags = entry.tags.map(normalizeText).filter(Boolean)
  const compactTags = entry.tags.map(compactText).filter(Boolean)
  const normSummary = normalizeText(entry.summary)
  const normHeadings = entry.headings.map(normalizeText).filter(Boolean)
  const headingsJoined = normHeadings.join(' ')

  return {
    entry,
    normPath,
    compactPath: compactText(pathNoExt),
    pathWords: extractWordSet(normPath),
    normTitle,
    compactTitle: compactText(entry.title),
    titleWords: extractWordSet(normTitle),
    normTags,
    compactTags,
    tagWords: extractWordSet(normTags.join(' ')),
    normSummary,
    compactSummary: compactText(entry.summary),
    summaryWords: extractWordSet(normSummary),
    headingsJoined,
    compactHeadings: compactText(headingsJoined),
    headingWords: extractWordSet(headingsJoined),
    normDomain: entry.domain.toLowerCase(),
  }
}

async function walkMarkdownFiles(refsDir: string, curDir: string, out: string[]): Promise<void> {
  const entries = await readdir(curDir, { withFileTypes: true }).catch(() => null)
  if (!entries) return

  for (const dirent of entries) {
    if (dirent.name.startsWith('.')) continue
    const full = join(curDir, dirent.name)
    if (dirent.isDirectory()) {
      try {
        assertWithinRoot(refsDir, full)
      } catch {
        continue
      }
      await walkMarkdownFiles(refsDir, full, out)
    } else if (dirent.isFile() && dirent.name.toLowerCase().endsWith('.md')) {
      try {
        assertWithinRoot(refsDir, full)
        out.push(full)
      } catch {
        // Ignore symlinks or paths escaping refsDir.
      }
    }
  }
}

async function loadIndex(rootDir?: string): Promise<IndexedRef[]> {
  const refsDir = resolveRefsRoot(rootDir)
  const cached = indexCache.get(refsDir)
  if (cached) return cached

  const files: string[] = []
  await walkMarkdownFiles(refsDir, refsDir, files)
  files.sort()

  const indexed: IndexedRef[] = []
  for (const absPath of files) {
    let raw: string
    try {
      raw = await readFile(absPath, 'utf8')
    } catch {
      continue
    }
    const relPath = relative(refsDir, absPath).split('\\').join('/')
    const parsed = parseMarkdown(relPath, raw)
    const entry: RefEntry = {
      path: relPath,
      domain: parsed.domain,
      title: parsed.title,
      summary: parsed.summary,
      tags: parsed.tags,
      headings: parsed.headings,
      lines: parsed.lines,
    }
    indexed.push(buildIndexedRef(entry))
  }

  indexed.sort((a, b) => a.entry.path.localeCompare(b.entry.path))
  indexCache.set(refsDir, indexed)
  return indexed
}

export function clearReferenceCache(): void {
  indexCache.clear()
}

export async function listReferences(rootDir?: string): Promise<RefEntry[]> {
  const indexed = await loadIndex(rootDir)
  return indexed.map((item) => item.entry)
}

function normalizeDomainFilter(domain?: string): string | undefined {
  if (!domain) return undefined
  const cleaned = domain.trim().toLowerCase()
  if (!cleaned) return undefined
  return DOMAIN_ALIASES[cleaned] ?? cleaned
}

function scoreEntry(
  item: IndexedRef,
  normQuery: string,
  compactQuery: string,
  tokens: string[],
  bigrams: string[],
): number {
  let score = 0

  // 1. Whole-query / phrase matches (highest precision signal)
  if (normQuery) {
    if (item.normTags.includes(normQuery) || (compactQuery && item.compactTags.includes(compactQuery))) {
      score += 130
    } else if (
      item.normTags.some((t) => hasPhraseMatch(t, normQuery))
      || (compactQuery.length >= 2 && item.compactTags.some((t) => t.includes(compactQuery)))
    ) {
      score += 75
    }

    if (item.normTitle === normQuery || (compactQuery && item.compactTitle === compactQuery)) {
      score += 140
    } else if (
      hasPhraseMatch(item.normTitle, normQuery)
      || (compactQuery.length >= 2 && isCjk(compactQuery) && item.compactTitle.includes(compactQuery))
    ) {
      score += 100
    }

    if (hasPhraseMatch(item.normPath, normQuery) || (compactQuery.length >= 3 && item.compactPath.includes(compactQuery))) {
      score += 85
    }

    if (
      hasPhraseMatch(item.headingsJoined, normQuery)
      || (compactQuery.length >= 2 && item.compactHeadings.includes(compactQuery))
    ) {
      score += 45
    }

    if (
      hasPhraseMatch(item.normSummary, normQuery)
      || (compactQuery.length >= 2 && item.compactSummary.includes(compactQuery))
    ) {
      score += 40
    }
  }

  // 2. Per-token scoring (handles bilingual mixed queries like "SQL 注入" or "APK 脱壳")
  let matchedTokens = 0
  for (const tok of tokens) {
    const cjk = isCjk(tok)
    const allowSubstr = cjk || tok.length >= 4
    let tokScore = 0

    // Tags
    if (item.normTags.includes(tok) || item.compactTags.includes(tok)) {
      tokScore += 50
    } else if (item.tagWords.has(tok)) {
      tokScore += 32
    } else if (allowSubstr && item.compactTags.some((t) => t.includes(tok))) {
      tokScore += 18
    }

    // Title
    if (item.titleWords.has(tok)) {
      tokScore += 36
    } else if (allowSubstr && (cjk ? item.compactTitle.includes(tok) : item.normTitle.includes(tok))) {
      tokScore += 16
    }

    // Path
    if (item.pathWords.has(tok)) {
      tokScore += 28
    } else if (allowSubstr && item.compactPath.includes(tok)) {
      tokScore += 14
    }

    // Headings
    if (item.headingWords.has(tok)) {
      tokScore += 18
    } else if (allowSubstr && (cjk ? item.compactHeadings.includes(tok) : item.headingsJoined.includes(tok))) {
      tokScore += 9
    }

    // Summary
    if (item.summaryWords.has(tok)) {
      tokScore += 14
    } else if (allowSubstr && (cjk ? item.compactSummary.includes(tok) : item.normSummary.includes(tok))) {
      tokScore += 7
    }

    // Domain exact match
    if (item.normDomain === tok || DOMAIN_ALIASES[tok] === item.normDomain) {
      tokScore += 14
    }

    if (tokScore > 0) {
      matchedTokens++
      score += tokScore
    }
  }

  // 3. CJK bigram boost for compound spaceless Chinese queries (e.g. "安卓脱壳")
  let bigramBoost = 0
  for (const bg of bigrams) {
    if (item.normTags.includes(bg) || item.compactTags.includes(bg)) bigramBoost += 22
    else if (item.compactTags.some((t) => t.includes(bg))) bigramBoost += 10
    if (item.compactTitle.includes(bg)) bigramBoost += 12
    if (item.compactHeadings.includes(bg)) bigramBoost += 6
    if (item.compactSummary.includes(bg)) bigramBoost += 4
  }
  score += Math.min(bigramBoost, 90)

  // 4. Multi-token coverage reward
  if (tokens.length > 1 && matchedTokens > 0) {
    const ratio = matchedTokens / tokens.length
    score += Math.round(ratio * 40)
    if (matchedTokens === tokens.length) {
      score += 35
    }
  }

  return score
}

function selectOverviewEntries(items: IndexedRef[], limit: number): RefEntry[] {
  const byDomain = new Map<string, RefEntry[]>()
  for (const item of items) {
    const list = byDomain.get(item.entry.domain) ?? []
    list.push(item.entry)
    byDomain.set(item.entry.domain, list)
  }

  const out: RefEntry[] = []
  const seen = new Set<string>()

  // Always surface core overview docs first
  const coreDocs = byDomain.get('core') ?? []
  for (const doc of coreDocs) {
    if (out.length >= limit) return out
    out.push(doc)
    seen.add(doc.path)
  }

  // Round-robin across remaining domains so all domains are represented
  const orderedDomains = [
    ...DOMAIN_ORDER.filter((d) => d !== 'core' && byDomain.has(d)),
    ...[...byDomain.keys()].filter((d) => !DOMAIN_ORDER.includes(d)).sort(),
  ]
  const indices = new Map<string, number>(orderedDomains.map((d) => [d, 0]))
  let progressed = true
  while (out.length < limit && progressed) {
    progressed = false
    for (const d of orderedDomains) {
      if (out.length >= limit) break
      const list = byDomain.get(d) ?? []
      const idx = indices.get(d) ?? 0
      if (idx < list.length) {
        const doc = list[idx]
        indices.set(d, idx + 1)
        if (!seen.has(doc.path)) {
          seen.add(doc.path)
          out.push(doc)
        }
        progressed = true
      }
    }
  }

  return out
}

export async function searchReferences(
  query?: string,
  domain?: string,
  limit?: number,
  rootDir?: string,
): Promise<RefEntry[]> {
  const all = await loadIndex(rootDir)
  const domFilter = normalizeDomainFilter(domain)
  const pool = domFilter ? all.filter((item) => item.normDomain === domFilter) : all

  const rawQuery = (query ?? '').trim()
  const normQuery = normalizeText(rawQuery)

  if (!normQuery) {
    if (domFilter) {
      const cap = limit !== undefined && Number.isFinite(limit) && limit > 0
        ? Math.min(Math.floor(limit), 100)
        : 50
      return pool.slice(0, cap).map((item) => item.entry)
    }
    const cap = limit !== undefined && Number.isFinite(limit) && limit > 0
      ? Math.min(Math.floor(limit), 100)
      : DEFAULT_OVERVIEW_LIMIT
    return selectOverviewEntries(pool, cap)
  }

  const cap = limit !== undefined && Number.isFinite(limit) && limit > 0
    ? Math.min(Math.floor(limit), 100)
    : DEFAULT_SEARCH_LIMIT

  const rawTokens = extractTokens(normQuery)
  const filteredTokens = rawTokens.filter((t) => !STOP_WORDS.has(t))
  const tokens = filteredTokens.length > 0 ? filteredTokens : rawTokens
  const compactQuery = compactText(rawQuery)
  const bigrams = extractCjkBigrams(tokens)

  const scored: Array<{ item: IndexedRef; score: number }> = []
  for (const item of pool) {
    const score = scoreEntry(item, normQuery, compactQuery, tokens, bigrams)
    if (score > 0) {
      scored.push({ item, score })
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.item.entry.title.length !== b.item.entry.title.length) {
      return a.item.entry.title.length - b.item.entry.title.length
    }
    return a.item.entry.path.localeCompare(b.item.entry.path)
  })

  return scored.slice(0, cap).map((s) => s.item.entry)
}

export async function readReference(
  relPath: string,
  offset?: number,
  limit?: number,
  rootDir?: string,
): Promise<{ path: string; content: string; totalLines: number; offset: number; truncated: boolean } | { error: string }> {
  if (typeof relPath !== 'string' || relPath.trim() === '') {
    return { error: 'Reference path is required.' }
  }

  const startOffset = offset ?? 0
  if (!Number.isSafeInteger(startOffset) || startOffset < 0) {
    return { error: 'offset must be a non-negative integer.' }
  }

  const rawLimit = limit ?? DEFAULT_READ_LIMIT
  if (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit) || rawLimit <= 0) {
    return { error: 'limit must be a positive number.' }
  }
  const effectiveLimit = Math.min(Math.floor(rawLimit), MAX_READ_LIMIT)

  let cleaned = relPath.trim().replace(/\\/g, '/')
  if (cleaned.includes('\0') || /^[a-zA-Z]:/.test(cleaned)) {
    return { error: 'Invalid reference path: path out of scope.' }
  }

  cleaned = cleaned.replace(/^(?:\.\/|\/)+/, '')
  if (cleaned.startsWith('references/')) {
    cleaned = cleaned.slice('references/'.length)
  }
  cleaned = cleaned.replace(/^(?:\.\/|\/)+/, '')

  if (!cleaned || cleaned === '.') {
    return { error: 'Invalid reference path.' }
  }

  const withExt = cleaned.toLowerCase().endsWith('.md') ? cleaned : `${cleaned}.md`
  const refsDir = resolveRefsRoot(rootDir)

  let realRefsDir: string
  let targetAbs: string
  try {
    // Resolve canonical root and check both raw normalized path and .md candidate fail-closed.
    realRefsDir = assertWithinRoot(refsDir, '.')
    assertWithinRoot(refsDir, cleaned)
    targetAbs = assertWithinRoot(refsDir, withExt)
  } catch {
    return { error: `Reference path out of scope: ${relPath}` }
  }

  try {
    const info = await stat(targetAbs)
    if (!info.isFile()) {
      return { error: `Reference is not a file: ${withExt}` }
    }
  } catch {
    return { error: `Reference not found: ${withExt}` }
  }

  let raw: string
  try {
    raw = await readFile(targetAbs, 'utf8')
  } catch (error) {
    return { error: `Failed to read reference: ${error instanceof Error ? error.message : String(error)}` }
  }

  const lines = splitLines(raw)
  const totalLines = lines.length
  const canonicalPath = relative(realRefsDir, targetAbs).split('\\').join('/')

  if (startOffset >= totalLines) {
    return {
      path: canonicalPath,
      content: '',
      totalLines,
      offset: startOffset,
      truncated: false,
    }
  }

  const slice = lines.slice(startOffset, startOffset + effectiveLimit)
  const truncated = startOffset + slice.length < totalLines

  return {
    path: canonicalPath,
    content: slice.join('\n'),
    totalLines,
    offset: startOffset,
    truncated,
  }
}

export function registerKnowledgeTools(ctx: any): void {
  ctx.tools.register(defineTool({
    name: 'search_references',
    description:
      'Search curated security reference playbooks and checklists by English or Chinese keywords, ' +
      'or list available docs by domain (core, web, native, mobile, protocol, malware, ai-security).',
    parameters: {
      query: {
        type: 'string',
        description: 'Optional keywords or phrase (EN or ZH), e.g. "SQL injection", "APK 脱壳", "Frida 17".',
      },
      domain: {
        type: 'string',
        description: 'Optional domain filter: core | web | native | mobile | protocol | malware | ai-security.',
      },
      limit: {
        type: 'number',
        description: 'Optional max results (default 8 for search, 20 for overview).',
      },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(args: { query?: string; domain?: string; limit?: number }) {
      const results = await searchReferences(args.query, args.domain, args.limit)
      const all = await listReferences()

      const counts = new Map<string, number>()
      for (const entry of all) {
        counts.set(entry.domain, (counts.get(entry.domain) ?? 0) + 1)
      }
      const domainSummary = [...counts.entries()]
        .sort((a, b) => {
          const ia = DOMAIN_ORDER.indexOf(a[0])
          const ib = DOMAIN_ORDER.indexOf(b[0])
          return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a[0].localeCompare(b[0])
        })
        .map(([d, n]) => `${d}(${n})`)
        .join(', ')

      if (results.length === 0) {
        return `No references matched. Available domains (${all.length} docs): ${domainSummary}.`
      }

      const lines: string[] = []
      if (!args.query?.trim() && !args.domain?.trim()) {
        lines.push(`Knowledge base (${all.length} docs): ${domainSummary}`)
        lines.push('')
      }
      for (const entry of results) {
        lines.push(`- ${entry.path} [${entry.domain}] — ${entry.title} (${entry.lines} lines)`)
        if (entry.summary) lines.push(`  ${entry.summary}`)
      }
      return lines.join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'read_reference',
    description:
      'Read a curated reference doc by relative path (e.g. "web/sqli.md" or "web/sqli"). ' +
      'Use search_references first if you do not know the exact path.',
    parameters: {
      path: {
        type: 'string',
        required: true,
        description: 'Path relative to references/ (leading ./, /, references/, and .md extension are optional).',
      },
      offset: {
        type: 'number',
        description: 'Optional 0-based line offset (default 0).',
      },
      limit: {
        type: 'number',
        description: 'Optional line count limit (default 400, max 600).',
      },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(args: { path: string; offset?: number; limit?: number }) {
      const res = await readReference(args.path, args.offset, args.limit)
      if ('error' in res) {
        return `${res.error}\nUse search_references to discover available reference paths.`
      }
      const shownCount = res.content === '' ? 0 : res.content.split('\n').length
      const header = res.offset > 0
        ? `[${res.path} lines ${res.offset + 1}-${res.offset + shownCount} of ${res.totalLines}]\n`
        : ''
      const footer = res.truncated
        ? `\n[truncated at line ${res.offset + shownCount}/${res.totalLines}; call read_reference(path="${res.path}", offset=${res.offset + shownCount}) to continue]`
        : ''
      return `${header}${res.content}${footer}`
    },
  }))
}
