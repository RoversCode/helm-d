// Plaintext knowledge router and tool registration for helm-d.
// Indexes packages/helmd/references/**/*.md on demand with bilingual (EN + ZH)
// search scoring and symlink-safe path containment.

import { readdirSync, readFileSync } from 'node:fs'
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

export interface ScoredRefEntry extends RefEntry {
  score: number
}

interface MultiWordTag {
  norm: string
  compact: string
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
  singleTags: Set<string>
  multiWordTags: MultiWordTag[]
  cjkTags: string[]
  singleCharCjkTags: string[]
  specificTagWords: Set<string>
  normSummary: string
  compactSummary: string
  summaryWords: Set<string>
  headingsJoined: string
  compactHeadings: string
  headingWords: Set<string>
  normDomain: string
}

interface IndexedCorpus {
  items: IndexedRef[]
  tokenDocFreq: Map<string, number>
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
  'a', 'about', 'after', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'before', 'between', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  'for', 'from', 'get', 'good', 'had', 'has', 'have', 'hello', 'help', 'hey', 'hi', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'like', 'make', 'me', 'more', 'most', 'my',
  'need', 'new', 'no', 'not', 'of', 'on', 'only', 'or', 'other', 'our', 'out', 'over',
  'please', 'set', 'should', 'show', 'so', 'some', 'tell', 'than', 'thanks', 'that', 'the',
  'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to', 'too',
  'under', 'up', 'us', 'use', 'using', 'very', 'want', 'was', 'way', 'we', 'were',
  'what', 'when', 'where', 'which', 'who', 'why', 'will', 'with', 'work', 'works', 'working', 'would',
  'yes', 'you', 'your',
])

// Everyday engineering/platform words that are valid search keywords when paired
// with security context, but too broad to trigger auto-hints by themselves.
const GENERIC_TERMS = new Set([
  'access', 'agent', 'ai', 'analysis', 'android', 'app', 'apps', 'apt', 'async', 'auth', 'await',
  'bash', 'batching', 'best', 'binary', 'branch', 'brew', 'bridge', 'broadcast', 'bug', 'business', 'bytes',
  'ca', 'cache', 'capture', 'case', 'chain', 'check', 'checklist', 'checkout', 'class', 'cli', 'client',
  'cloud', 'code', 'commit', 'compat', 'compiler', 'component', 'compose', 'concurrency', 'confidence', 'config',
  'control', 'coupon', 'create', 'css', 'csv', 'curl',
  'data', 'date', 'debian', 'decision', 'default', 'defense', 'deliverable', 'diff', 'direct', 'directory', 'discovery',
  'dns', 'doc', 'docker', 'docs', 'dom', 'domain', 'domains', 'dump', 'dynamic',
  'encoding', 'endpoint', 'endpoints', 'error', 'errors', 'evaluation', 'evidence', 'exit', 'explain', 'express',
  'fabric', 'fail', 'failed', 'file', 'files', 'filter', 'find', 'finding', 'fix', 'forge', 'format', 'formatter', 'framing', 'function',
  'git', 'go', 'grid',
  'hash', 'hashes', 'header', 'headers', 'hidden', 'horizontal', 'html', 'http', 'https',
  'incident', 'index', 'indexes', 'indirect', 'info', 'input', 'install', 'intake', 'intel', 'intent', 'ios', 'issue',
  'java', 'javascript', 'js', 'json',
  'key', 'keys',
  'layout', 'linux', 'list', 'llm', 'local', 'log', 'logic', 'logs',
  'machine', 'macos', 'magic', 'markdown', 'matrix', 'memory', 'merge', 'message', 'messages', 'metadata', 'method', 'methodology',
  'migration', 'mirror', 'mobile', 'mode', 'model', 'module', 'mssql', 'multi', 'mutation', 'mysql',
  'native', 'network', 'nginx', 'node', 'nodejs', 'npm',
  'offset', 'optimize', 'origin', 'output',
  'package', 'packet', 'page', 'param', 'parameter', 'parameters', 'parse', 'patch', 'path', 'payment',
  'performance', 'php', 'pip', 'pnpm', 'port', 'postgres', 'postgresql', 'powershell', 'process', 'project', 'protection', 'proxy', 'python',
  'queries', 'query', 'quicksort',
  'ram', 'react', 'read', 'readme', 'rebase', 'refactor', 'report', 'reporting', 'request', 'response', 'responsive', 'reverse', 'run',
  'schema', 'scoop', 'scoring', 'script', 'scripts', 'search', 'security', 'server', 'service', 'session',
  'setup', 'severity', 'shell', 'sort', 'source', 'sql', 'sqlite', 'stage', 'stages', 'state', 'static', 'status', 'string',
  'summary', 'supply', 'svg', 'swift', 'system',
  'table', 'target', 'tcp', 'template', 'templates', 'test', 'testing', 'tests', 'text', 'time', 'timeout',
  'token', 'tool', 'toolbox', 'tools', 'traffic', 'tree', 'turn', 'type', 'typescript', 'typo',
  'ubuntu', 'udp', 'ui', 'union', 'unit', 'update', 'url', 'user',
  'verification', 'verify', 'version', 'vertical', 'vm',
  'web', 'windows', 'winget', 'workflow', 'write',
  'xml', 'yaml',
])

const GENERIC_CJK_TERMS = new Set([
  '一下', '一个', '什么', '代码', '代理', '信息', '信息收集', '修改', '兼容', '兼容性',
  '写个', '分析', '前端', '动态', '动态分析', '可以', '坑点', '处理', '备份', '安全',
  '安装', '安装指南', '安卓', '实现', '工具', '工具安装', '工具矩阵', '工具选型', '工作流',
  '帮我', '应用', '开发', '怎么', '性能', '总结', '报告', '报告模板', '排障', '排序',
  '接口', '文件', '文档', '方法', '方法论', '日志', '时间', '更新', '有没有', '服务',
  '架构', '查看', '检查', '检验', '样本', '样本分析', '模型', '模式', '模板', '测试',
  '环境', '环境配置', '用于', '移动', '移动端', '算法', '系统', '组件', '网络', '翻译',
  '脚本', '苹果', '补丁', '解决', '解析', '评分', '请问', '超时', '运行', '迁移',
  '这个', '那个', '配置', '错别字', '问题', '静态', '静态分析', '页面', '验证', '交付',
  '快速', '快速分析', '效果评估', '批处理', '状态机', '长连接', '广播', '如何', '看看',
  '改个', '使用', '数据', '状态', '依赖', '会议', '纪要',
])

const indexCache = new Map<string, IndexedCorpus>()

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
    .replace(/[-_./\\:()[\],&+!?'"`~|;，。！？、：；（）【】《》“”‘’]+/g, ' ')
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

function extractOrderedTokens(norm: string): string[] {
  return norm.match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) ?? []
}

function extractWordSet(norm: string): Set<string> {
  return new Set(extractTokens(norm))
}

function isCjk(token: string): boolean {
  return /^[\u4e00-\u9fff]+$/.test(token)
}

function hasCjk(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text)
}

function isPureDigits(token: string): boolean {
  return /^\d+$/.test(token)
}

function isGenericToken(token: string): boolean {
  return isCjk(token) ? GENERIC_CJK_TERMS.has(token) : GENERIC_TERMS.has(token)
}

function tokenSpecificity(token: string): number {
  return isGenericToken(token) ? 0.2 : 1.0
}

function extractCjkBigrams(tokens: string[]): string[] {
  const bigrams: string[] = []
  const seen = new Set(tokens)
  for (const tok of tokens) {
    if (!isCjk(tok) || tok.length < 3) continue
    for (let i = 0; i <= tok.length - 2; i++) {
      const bg = tok.slice(i, i + 2)
      if (!seen.has(bg) && !GENERIC_CJK_TERMS.has(bg)) {
        seen.add(bg)
        bigrams.push(bg)
      }
    }
  }
  return bigrams
}

function extractAdjacentPairs(orderedTokens: string[]): string[] {
  const pairs: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < orderedTokens.length - 1; i++) {
    const a = orderedTokens[i]
    const b = orderedTokens[i + 1]
    if (isCjk(a) || isCjk(b)) continue
    if (STOP_WORDS.has(a) || STOP_WORDS.has(b)) continue
    if (isPureDigits(a) && isPureDigits(b)) continue
    // Require at least one non-generic token in the pair so "git status" doesn't form a phrase boost.
    if (isGenericToken(a) && isGenericToken(b)) continue
    const pair = `${a} ${b}`
    if (!seen.has(pair)) {
      seen.add(pair)
      pairs.push(pair)
    }
  }
  return pairs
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

function hasPrefixWordMatch(words: Set<string>, tok: string): boolean {
  if (isCjk(tok) || tok.length < 5 || isPureDigits(tok) || isGenericToken(tok)) return false
  for (const w of words) {
    if (w.length > tok.length && w.startsWith(tok)) return true
  }
  return false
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

  const singleTags = new Set<string>()
  const multiWordTags: MultiWordTag[] = []
  const cjkTags: string[] = []
  const singleCharCjkTags: string[] = []
  const specificTagWords = new Set<string>()

  for (let i = 0; i < normTags.length; i++) {
    const nt = normTags[i]
    const ct = compactTags[i] ?? nt.replace(/\s+/g, '')
    const parts = nt.split(' ').filter(Boolean)

    if (hasCjk(ct)) {
      if (ct.length >= 2) cjkTags.push(ct)
      else if (ct.length === 1) singleCharCjkTags.push(ct)
    }

    if (parts.length === 1) {
      singleTags.add(nt)
      if (!isGenericToken(nt) && !isPureDigits(nt)) specificTagWords.add(nt)
    } else if (parts.length >= 2) {
      multiWordTags.push({ norm: nt, compact: ct })
      for (const p of parts) {
        if (p.length >= 2 && !isPureDigits(p) && !STOP_WORDS.has(p) && !isGenericToken(p)) {
          specificTagWords.add(p)
        }
      }
    }
  }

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
    singleTags,
    multiWordTags,
    cjkTags,
    singleCharCjkTags,
    specificTagWords,
    normSummary,
    compactSummary: compactText(entry.summary),
    summaryWords: extractWordSet(normSummary),
    headingsJoined,
    compactHeadings: compactText(headingsJoined),
    headingWords: extractWordSet(headingsJoined),
    normDomain: entry.domain.toLowerCase(),
  }
}

function buildCorpus(indexed: IndexedRef[]): IndexedCorpus {
  indexed.sort((a, b) => a.entry.path.localeCompare(b.entry.path))
  const tokenDocFreq = new Map<string, number>()
  for (const item of indexed) {
    const seen = new Set<string>()
    for (const t of item.singleTags) seen.add(t)
    for (const t of item.titleWords) seen.add(t)
    for (const t of item.pathWords) seen.add(t)
    for (const t of item.cjkTags) seen.add(t)
    for (const tok of seen) {
      tokenDocFreq.set(tok, (tokenDocFreq.get(tok) ?? 0) + 1)
    }
  }
  return { items: indexed, tokenDocFreq }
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

function walkMarkdownFilesSync(refsDir: string, curDir: string, out: string[]): void {
  let entries
  try {
    entries = readdirSync(curDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const dirent of entries) {
    if (dirent.name.startsWith('.')) continue
    const full = join(curDir, dirent.name)
    if (dirent.isDirectory()) {
      try {
        assertWithinRoot(refsDir, full)
      } catch {
        continue
      }
      walkMarkdownFilesSync(refsDir, full, out)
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

async function loadIndex(rootDir?: string): Promise<IndexedCorpus> {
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
    indexed.push(buildIndexedRef({
      path: relPath,
      domain: parsed.domain,
      title: parsed.title,
      summary: parsed.summary,
      tags: parsed.tags,
      headings: parsed.headings,
      lines: parsed.lines,
    }))
  }

  const corpus = buildCorpus(indexed)
  indexCache.set(refsDir, corpus)
  return corpus
}

function loadIndexSync(rootDir?: string): IndexedCorpus {
  const refsDir = resolveRefsRoot(rootDir)
  const cached = indexCache.get(refsDir)
  if (cached) return cached

  const files: string[] = []
  walkMarkdownFilesSync(refsDir, refsDir, files)
  files.sort()

  const indexed: IndexedRef[] = []
  for (const absPath of files) {
    let raw: string
    try {
      raw = readFileSync(absPath, 'utf8')
    } catch {
      continue
    }
    const relPath = relative(refsDir, absPath).split('\\').join('/')
    const parsed = parseMarkdown(relPath, raw)
    indexed.push(buildIndexedRef({
      path: relPath,
      domain: parsed.domain,
      title: parsed.title,
      summary: parsed.summary,
      tags: parsed.tags,
      headings: parsed.headings,
      lines: parsed.lines,
    }))
  }

  const corpus = buildCorpus(indexed)
  indexCache.set(refsDir, corpus)
  return corpus
}

export function clearReferenceCache(): void {
  indexCache.clear()
}

export async function warmReferenceIndex(rootDir?: string): Promise<void> {
  await loadIndex(rootDir)
}

export async function listReferences(rootDir?: string): Promise<RefEntry[]> {
  const corpus = await loadIndex(rootDir)
  return corpus.items.map((item) => item.entry)
}

function normalizeDomainFilter(domain?: string): string | undefined {
  if (!domain) return undefined
  const cleaned = domain.trim().toLowerCase()
  if (!cleaned) return undefined
  return DOMAIN_ALIASES[cleaned] ?? cleaned
}

function dfMultiplier(tokenDocFreq: Map<string, number>, tok: string): number {
  const df = tokenDocFreq.get(tok) ?? 1
  if (df <= 2) return 1.15
  if (df <= 4) return 1.0
  return 0.75
}

function scoreEntry(
  item: IndexedRef,
  normQuery: string,
  compactQuery: string,
  tokens: string[],
  bigrams: string[],
  adjacentPairs: string[],
  tokenDocFreq: Map<string, number>,
): number {
  let score = 0
  let specificSignals = 0
  const matchedCjkTags = new Set<string>()
  const wholeQueryGeneric = tokens.length > 0 && tokens.every((t) => isGenericToken(t) || isPureDigits(t))
  const wholeWeight = wholeQueryGeneric ? 0.25 : 1.0

  // 1. Whole-query phrase matches (highest precision for direct lookups)
  if (normQuery && normQuery.length >= 2) {
    if (item.normTags.includes(normQuery) || (compactQuery.length >= 2 && item.compactTags.includes(compactQuery))) {
      score += Math.round(130 * wholeWeight)
      if (!wholeQueryGeneric) specificSignals += 2
    } else if (
      !wholeQueryGeneric && (
        item.normTags.some((t) => hasPhraseMatch(t, normQuery))
        || (compactQuery.length >= 2 && isCjk(compactQuery) && item.compactTags.some((t) => t.includes(compactQuery)))
      )
    ) {
      score += 75
      specificSignals += 1
    }

    if (item.normTitle === normQuery || (compactQuery.length >= 2 && item.compactTitle === compactQuery)) {
      score += Math.round(140 * wholeWeight)
      if (!wholeQueryGeneric) specificSignals += 2
    } else if (
      hasPhraseMatch(item.normTitle, normQuery)
      || (compactQuery.length >= 2 && isCjk(compactQuery) && !GENERIC_CJK_TERMS.has(compactQuery) && item.compactTitle.includes(compactQuery))
    ) {
      score += Math.round(95 * wholeWeight)
      if (!wholeQueryGeneric) specificSignals += 1
    }

    if (hasPhraseMatch(item.normPath, normQuery)) {
      score += Math.round(80 * wholeWeight)
      if (!wholeQueryGeneric) specificSignals += 1
    }

    if (hasPhraseMatch(item.headingsJoined, normQuery)) {
      score += Math.round(40 * wholeWeight)
      if (!wholeQueryGeneric) specificSignals += 1
    }

    if (hasPhraseMatch(item.normSummary, normQuery)) {
      score += Math.round(35 * wholeWeight)
      if (!wholeQueryGeneric) specificSignals += 1
    }
  }

  // 2. Reverse multi-word & CJK tag matching (extracts exact canonical security tags inside longer prompts)
  let reverseMultiBoost = 0
  for (const mt of item.multiWordTags) {
    if (hasPhraseMatch(normQuery, mt.norm) || (mt.compact.length >= 5 && hasPhraseMatch(compactQuery, mt.compact))) {
      const mtParts = mt.norm.split(' ')
      const isGenericPhrase = mtParts.every((p) => isGenericToken(p) || STOP_WORDS.has(p))
      if (isGenericPhrase) {
        reverseMultiBoost += 25
      } else {
        const pathFocusBonus = mt.compact.length >= 5 && item.compactPath.includes(mt.compact) ? 35 : 0
        reverseMultiBoost += 105 + pathFocusBonus
        specificSignals += 2
      }
    }
  }
  score += Math.min(reverseMultiBoost, 220)

  let reverseCjkBoost = 0
  for (const ct of item.cjkTags) {
    if (hasPhraseMatch(compactQuery, ct)) {
      matchedCjkTags.add(ct)
      if (GENERIC_CJK_TERMS.has(ct)) {
        reverseCjkBoost += 14
      } else {
        const uniqueBonus = (tokenDocFreq.get(ct) ?? 1) === 1 ? 30 : 0
        const lenBonus = (ct.length >= 3 ? 92 : 78) + uniqueBonus
        reverseCjkBoost += Math.round(lenBonus * dfMultiplier(tokenDocFreq, ct))
        specificSignals += 1
      }
    }
  }
  score += Math.min(reverseCjkBoost, 190)

  for (const sc of item.singleCharCjkTags) {
    if (compactQuery === sc) {
      score += 65
      specificSignals += 1
    }
  }

  // 3. Adjacent two-word query phrase matches against title/path (e.g. "frida 17", "ghidra headless", "vmp pe")
  let pairBoost = 0
  for (const pair of adjacentPairs) {
    if (hasPhraseMatch(item.normTitle, pair)) {
      pairBoost += 48
      specificSignals += 1
    } else if (hasPhraseMatch(item.normPath, pair)) {
      pairBoost += 40
      specificSignals += 1
    }
  }
  score += Math.min(pairBoost, 100)

  // 4. Per-token scoring (word-bounded, specificity-calibrated, DF-weighted)
  let matchedSpecificTokens = 0
  let specificTokenCount = 0
  for (const tok of tokens) {
    const cjk = isCjk(tok)
    const digits = isPureDigits(tok)

    // Skip single-character ASCII noise and 1-2 digit standalone numbers (handled via adjacent pairs/tags).
    if (!cjk && tok.length < 2) continue
    if (digits && tok.length < 3) continue

    const generic = isGenericToken(tok)
    const coveredBySpecificCjkTag = cjk && [...matchedCjkTags].some((ct) => !GENERIC_CJK_TERMS.has(ct) && tok.includes(ct))
    if (!generic && !digits) specificTokenCount++

    const weight = digits ? 0.6 : tokenSpecificity(tok) * dfMultiplier(tokenDocFreq, tok)
    let tokScore = 0

    // Tags (single-word exact tags + non-generic halves of multi-word tags)
    if (item.singleTags.has(tok)) {
      if (!matchedCjkTags.has(tok)) {
        const uniqueBonus = !generic && !digits && (tokenDocFreq.get(tok) ?? 1) === 1 ? 35 : 0
        tokScore += 52 + uniqueBonus
      }
    } else if (!generic && !digits && item.specificTagWords.has(tok)) {
      tokScore += 28
    } else if (hasPrefixWordMatch(item.singleTags, tok) || hasPrefixWordMatch(item.specificTagWords, tok)) {
      tokScore += 20
    } else if (cjk && !generic && !matchedCjkTags.has(tok) && tok.length >= 2 && item.cjkTags.some((t) => t.includes(tok))) {
      tokScore += 22
    }

    // Title
    if (item.titleWords.has(tok)) {
      tokScore += 36
    } else if (hasPrefixWordMatch(item.titleWords, tok)) {
      tokScore += 18
    } else if (cjk && !generic && tok.length >= 2 && item.compactTitle.includes(tok)) {
      tokScore += 22
    }

    // Path
    if (item.pathWords.has(tok)) {
      tokScore += 28
    } else if (hasPrefixWordMatch(item.pathWords, tok)) {
      tokScore += 14
    }

    // Headings & summary (skip standalone numbers here to avoid matching random version numbers / line refs)
    if (!digits) {
      if (item.headingWords.has(tok)) {
        tokScore += 16
      } else if (hasPrefixWordMatch(item.headingWords, tok)) {
        tokScore += 8
      } else if (cjk && !generic && tok.length >= 2 && item.compactHeadings.includes(tok)) {
        tokScore += 10
      }

      if (item.summaryWords.has(tok)) {
        tokScore += 12
      } else if (hasPrefixWordMatch(item.summaryWords, tok)) {
        tokScore += 6
      } else if (cjk && !generic && tok.length >= 2 && item.compactSummary.includes(tok)) {
        tokScore += 8
      }
    }

    // Domain exact match (low weight so mentioning "web" or "mobile" alone never fires)
    if (!digits && (item.normDomain === tok || DOMAIN_ALIASES[tok] === item.normDomain)) {
      tokScore += 10
    }

    let countedSpecific = false
    if (tokScore > 0) {
      const weighted = Math.round(tokScore * weight)
      if (weighted > 0) {
        score += weighted
        if (!generic && !digits && tokScore >= 16) {
          matchedSpecificTokens++
          specificSignals += 1
          countedSpecific = true
        }
      }
    }
    if (!countedSpecific && !generic && coveredBySpecificCjkTag) {
      matchedSpecificTokens++
    }
  }

  // 5. Filtered CJK bigram boost for spaceless Chinese phrases (e.g. "流量" inside "解析PCAP流量")
  let bigramBoost = 0
  for (const bg of bigrams) {
    if (matchedCjkTags.has(bg)) continue
    let bgScore = 0
    if (item.cjkTags.some((t) => t !== bg && t.includes(bg) && !GENERIC_CJK_TERMS.has(t))) bgScore += 20
    if (item.compactTitle.includes(bg)) bgScore += 14
    if (item.compactHeadings.includes(bg)) bgScore += 8
    if (item.compactSummary.includes(bg)) bgScore += 6
    if (bgScore > 0) {
      bigramBoost += bgScore
      if (bgScore >= 20) specificSignals += 1
    }
  }
  score += Math.min(bigramBoost, 64)

  // 6. Multi-signal coverage reward for queries with multiple specific security tokens
  if (specificTokenCount > 1 && matchedSpecificTokens > 0) {
    const ratio = matchedSpecificTokens / specificTokenCount
    score += Math.round(ratio * 35)
    if (matchedSpecificTokens === specificTokenCount) {
      score += 25
    }
  }

  // 7. Calibration cap: documents matched ONLY by everyday generic words never cross high-confidence thresholds.
  if (specificSignals === 0) {
    score = Math.min(score, 45)
  }

  return Math.round(score)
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

function scoreCorpus(
  corpus: IndexedCorpus,
  query: string,
  domain?: string,
  limit?: number,
): ScoredRefEntry[] {
  const rawQuery = (query ?? '').trim()
  const normQuery = normalizeText(rawQuery)
  if (!normQuery) return []

  const domFilter = normalizeDomainFilter(domain)
  const pool = domFilter ? corpus.items.filter((item) => item.normDomain === domFilter) : corpus.items
  const cap = limit !== undefined && Number.isFinite(limit) && limit > 0
    ? Math.min(Math.floor(limit), 100)
    : DEFAULT_SEARCH_LIMIT

  const orderedTokens = extractOrderedTokens(normQuery)
  const rawTokens = [...new Set(orderedTokens)]
  const filteredTokens = rawTokens.filter((t) => !STOP_WORDS.has(t))
  const tokens = filteredTokens.length > 0 ? filteredTokens : rawTokens
  const compactQuery = compactText(rawQuery)
  const bigrams = extractCjkBigrams(tokens)
  const adjacentPairs = extractAdjacentPairs(orderedTokens)

  const scored: Array<{ item: IndexedRef; score: number }> = []
  for (const item of pool) {
    const score = scoreEntry(item, normQuery, compactQuery, tokens, bigrams, adjacentPairs, corpus.tokenDocFreq)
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

  return scored.slice(0, cap).map((s) => ({ ...s.item.entry, score: s.score }))
}

export async function searchReferencesScored(
  query: string,
  domain?: string,
  limit?: number,
  rootDir?: string,
): Promise<ScoredRefEntry[]> {
  const corpus = await loadIndex(rootDir)
  return scoreCorpus(corpus, query, domain, limit)
}

export function searchReferencesScoredSync(
  query: string,
  domain?: string,
  limit?: number,
  rootDir?: string,
): ScoredRefEntry[] {
  const corpus = loadIndexSync(rootDir)
  return scoreCorpus(corpus, query, domain, limit)
}

export async function searchReferences(
  query?: string,
  domain?: string,
  limit?: number,
  rootDir?: string,
): Promise<RefEntry[]> {
  const corpus = await loadIndex(rootDir)
  const domFilter = normalizeDomainFilter(domain)
  const pool = domFilter ? corpus.items.filter((item) => item.normDomain === domFilter) : corpus.items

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

  return scoreCorpus(corpus, rawQuery, domain, limit).map(({ score: _score, ...entry }) => entry)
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
