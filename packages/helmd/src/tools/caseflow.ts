// Clean 5-tool Case lifecycle surface for helm-d:
// begin_case, case_status, save_evidence, record_finding, end_case.
// Available from Turn 1 with zero artificial paperwork gates.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'
import {
  bindCase,
  bindCaseByName,
  casesRoot,
  closeCase,
  createCase,
  getBoundCase,
  listCasesOnDisk,
  listEvidenceMeta,
  loadCaseMd,
  loadFindings,
  saveEvidence,
  unbindCase,
  upsertFinding,
  CASE_OUTCOMES,
  FINDING_SEVERITIES,
  FINDING_STATUSES,
  type CaseOutcome,
  type FindingSeverity,
  type FindingStatus,
} from '../case.js'
import { assertWithinRoot, safeService } from '../seam.js'

interface ExecLike {
  agent?: {
    id?: string
    cwd?: string
    workspace?: string
    session?: {
      id?: string
      header?: { cwd?: string }
    }
  }
}

const PREVIEW_LIMIT = 4096

function sessionIdOf(exec?: ExecLike): string | undefined {
  return exec?.agent?.id ?? exec?.agent?.session?.id
}

function sessionWorkspace(ctx: unknown, exec?: ExecLike): string | undefined {
  const session = exec?.agent?.session
  if (session !== undefined && session !== null) {
    const wd = safeService<{ get?: (s: unknown) => unknown }>(ctx, 'workingDirectory')
    if (wd && typeof wd.get === 'function') {
      try {
        const dir = wd.get(session)
        if (typeof dir === 'string' && dir.trim() !== '') return dir.trim()
      } catch { /* fall back to legacy session header / agent fields */ }
    }
  }
  return exec?.agent?.session?.header?.cwd ?? exec?.agent?.cwd ?? exec?.agent?.workspace
}

function resolveFileSafe(filePath: string, allowedRoots: string[]): string {
  const trimmed = filePath.trim()
  if (!trimmed) {
    throw new Error('file path is required')
  }
  if (isAbsolute(trimmed)) {
    const abs = resolve(trimmed)
    for (const root of allowedRoots) {
      try {
        return assertWithinRoot(root, abs)
      } catch { /* try next allowed root */ }
    }
    throw new Error(`file path escapes allowed workspace directories: ${filePath}`)
  }

  let firstContained: string | null = null
  for (const root of allowedRoots) {
    try {
      const candidate = assertWithinRoot(root, trimmed)
      if (existsSync(candidate)) return candidate
      if (firstContained === null) firstContained = candidate
    } catch { /* try next allowed root */ }
  }
  if (firstContained !== null) return firstContained
  throw new Error(`file path escapes allowed workspace directories: ${filePath}`)
}

export function registerCaseTools(ctx: any): void {
  ctx.tools.register(defineTool({
    name: 'begin_case',
    description:
      'Create and bind a structured case workspace (<workspace>/helmd-cases/<date>-<slug>/) ' +
      'with sample/, evidence/, scripts/, and CASE.md. Optionally hashes sample files into evidence/.',
    parameters: {
      goal: { type: 'string', required: true, description: 'Investigation goal / deliverable.' },
      samples: { type: 'array', items: { type: 'string' }, description: 'Optional local sample file paths to copy and SHA-256 hash.' },
      name: { type: 'string', description: 'Optional short slug name for the case directory.' },
      scope: { type: 'array', items: { type: 'string' }, description: 'Optional target scope list (hosts, domains, CIDRs, apps).' },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(args: { goal: string; samples?: string[]; name?: string; scope?: string[] }, exec?: ExecLike) {
      const sid = sessionIdOf(exec)
      const existing = getBoundCase(sid)
      if (existing && existing.status === 'open') {
        return `A case is already bound to this session: ${existing.name} (${existing.dir}). Close it with end_case() first, or inspect it with case_status().`
      }
      const root = sessionWorkspace(ctx, exec)
      try {
        const meta = await createCase({
          goal: args.goal?.trim() || 'unspecified',
          samples: args.samples ?? [],
          name: args.name,
          scope: args.scope,
          root,
        })
        bindCase(sid, meta)
        const evidenceDir = `${meta.dir.replace(/[\\/]+$/, '')}/evidence/`
        return [
          `Case opened: ${meta.name}`,
          `Workspace: ${meta.dir}`,
          `Evidence dir: ${evidenceDir} (redirect large CLI outputs >4KB here, then ingest via save_evidence(file=...))`,
          `Goal: ${meta.goal}`,
          ...(meta.samples && meta.samples.length > 0
            ? [`Samples hashed: ${meta.samples.map((s) => `${s.name} (${s.sha256.slice(0, 12)})`).join(', ')}`]
            : []),
        ].join('\n')
      } catch (error) {
        return `ERROR — ${error instanceof Error ? error.message : String(error)}`
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'case_status',
    description:
      'Inspect the active case from disk (header, recent timeline, evidence list, findings). ' +
      'Pass `name` to resume/bind an existing case on disk.',
    parameters: {
      name: { type: 'string', description: 'Optional case folder name on disk to bind and resume.' },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(args: { name?: string }, exec?: ExecLike) {
      const sid = sessionIdOf(exec)
      const root = sessionWorkspace(ctx, exec)
      let active = getBoundCase(sid)

      if (args.name?.trim()) {
        if (!sid) {
          return 'ERROR — session id unavailable; cannot bind case.'
        }
        const bound = await bindCaseByName(sid, args.name.trim(), root)
        if (!bound) {
          return `Case "${args.name.trim()}" not found under ${casesRoot(root)}.`
        }
        active = bound
      }

      if (!active) {
        const cases = await listCasesOnDisk(root)
        if (cases.length === 0) {
          return `No active case bound to this session, and no cases found under ${casesRoot(root)}. Call begin_case(goal) to start one.`
        }
        return [
          'No active case bound to this session. Recent cases on disk:',
          ...cases.slice(0, 8).map((c) =>
            `  - ${c.name} [${c.status}] (${c.evidenceCount} evidence, ${c.findingCount} findings) — ${c.goal.slice(0, 70)}`,
          ),
          'Call case_status(name: "<case-name>") to resume one, or begin_case(goal) to open a new case.',
        ].join('\n')
      }

      const [md, evidence, findings] = await Promise.all([
        loadCaseMd(active.dir).catch(() => ''),
        listEvidenceMeta(active.dir),
        loadFindings(active.dir),
      ])
      const timeline = md.split('\n').filter((l) => l.startsWith('- [')).slice(-8)
      return [
        `Case: ${active.name} [${active.status}]`,
        `Workspace: ${active.dir}`,
        `Goal: ${active.goal}`,
        ...(active.scope && active.scope.length > 0 ? [`Scope: ${active.scope.join(', ')}`] : []),
        '',
        `Evidence (${evidence.length}):`,
        ...(evidence.length > 0
          ? evidence.slice(-10).map((e) => `  - ${e.id} (${e.label}, ${e.bytes}B): ${e.summary || e.file}`)
          : ['  (none)']),
        '',
        `Findings (${findings.length}):`,
        ...(findings.length > 0
          ? findings.map((f) => `  - ${f.id} [${f.severity}/${f.status}] ${f.title} (${f.evidenceIds.join(', ')})`)
          : ['  (none)']),
        '',
        'Recent timeline:',
        ...(timeline.length > 0 ? timeline : ['  (empty)']),
      ].join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'save_evidence',
    description:
      'Persist raw external CLI output or a file into the active case evidence/ directory with an E-xxx id. ' +
      'For large CLI outputs (>4KB), redirect shell output to <case_dir>/evidence/<name>.log (or workspace/tmp) and pass `file` ' +
      'instead of inline `content` — preserves exact raw bytes on disk while saving context tokens.',
    parameters: {
      label: { type: 'string', required: true, description: 'Short source label, e.g. "nmap-scan", "strings", "frida-trace".' },
      content: { type: 'string', description: 'Raw text output to persist inline (best for concise outputs <=4KB).' },
      file: { type: 'string', description: 'Preferred for large outputs (>4KB): local file path inside case dir, workspace, or tmpdir to ingest verbatim.' },
      summary: { type: 'string', description: 'Short 1-line summary of what this evidence shows.' },
      cmd: { type: 'string', description: 'Exact command that produced this output.' },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(
      args: { label: string; content?: string; file?: string; summary?: string; cmd?: string },
      exec?: ExecLike,
    ) {
      const active = getBoundCase(sessionIdOf(exec))
      if (!active) return 'No active case. Call begin_case(goal) first.'

      let raw = args.content ?? ''
      if (!raw && args.file) {
        const ws = sessionWorkspace(ctx, exec)
        const workspace = ws ?? process.cwd()
        const allowedRoots = [...new Set([active.dir, workspace, tmpdir()])]
        let safePath: string
        try {
          safePath = resolveFileSafe(args.file, allowedRoots)
        } catch (error) {
          return `REJECTED — ${error instanceof Error ? error.message : String(error)}`
        }
        if (!existsSync(safePath) || !statSync(safePath).isFile()) {
          return `ERROR — file not found: ${args.file}`
        }
        raw = await readFile(safePath, 'utf8')
      }
      if (!raw.trim()) return 'ERROR — empty content; nothing saved.'

      const summary = args.summary?.trim() || raw.split('\n').find((l) => l.trim())?.trim().slice(0, 120) || args.label
      const saved = await saveEvidence(active.dir, args.label, raw, summary, { cmd: args.cmd })
      const lines = [
        saved.dedup
          ? `[evidence: ${saved.id} deduplicated (identical sha256) in ${active.name}]`
          : `[evidence: ${saved.id} saved (${saved.bytes} bytes, sha256=${saved.sha256.slice(0, 12)}) → ${saved.path}]`,
      ]
      if (raw.length > PREVIEW_LIMIT * 2) {
        lines.push(`[preview truncated; full ${saved.bytes} bytes stored on disk at ${saved.path}]`)
      }
      return lines.join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'record_finding',
    description:
      'Create a new finding (returns F-xxx) or update an existing finding when `id` is passed. ' +
      'Every cited evidence id must exist in the active case evidence/ directory.',
    parameters: {
      title: { type: 'string', required: true, description: 'Concise finding title.' },
      severity: { type: 'string', required: true, description: `One of: ${FINDING_SEVERITIES.join(' | ')}.` },
      detail: { type: 'string', required: true, description: 'Technical root cause, observations, and impact.' },
      evidence_ids: { type: 'array', items: { type: 'string' }, required: true, description: 'Cited E-xxx ids, e.g. ["E-001", "E-002"].' },
      repro_cmd: { type: 'string', required: true, description: 'Reusable command or steps to reproduce.' },
      target: { type: 'string', description: 'Affected endpoint, binary, function, or host.' },
      id: { type: 'string', description: 'Existing finding id (e.g. "F-001") to update in place.' },
      status: { type: 'string', description: `Status: ${FINDING_STATUSES.join(' | ')} (default: candidate).` },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(
      args: {
        title: string
        severity: string
        detail: string
        evidence_ids: string[]
        repro_cmd: string
        target?: string
        id?: string
        status?: string
      },
      exec?: ExecLike,
    ) {
      const active = getBoundCase(sessionIdOf(exec))
      if (!active) return 'No active case. Call begin_case(goal) first.'
      try {
        const res = await upsertFinding(active.dir, {
          id: args.id,
          title: args.title,
          severity: args.severity as FindingSeverity,
          detail: args.detail,
          evidenceIds: args.evidence_ids ?? [],
          reproCmd: args.repro_cmd,
          target: args.target,
          status: args.status as FindingStatus | undefined,
        })
        const f = res.finding
        return [
          `${res.created ? 'Finding recorded' : 'Finding updated'}: ${f.id} [${f.severity}/${f.status}] ${f.title}`,
          `Evidence: ${f.evidenceIds.join(', ')}${f.target ? ` | Target: ${f.target}` : ''}`,
          `Repro: ${f.reproCmd}`,
        ].join('\n')
      } catch (error) {
        return `REJECTED — ${error instanceof Error ? error.message : String(error)}`
      }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'end_case',
    description:
      'Close the active case, write final report.md, stamp CASE.md with the outcome, and unbind this session.',
    parameters: {
      summary: { type: 'string', required: true, description: 'Concise closing summary of results or remaining limits.' },
      outcome: {
        type: 'string',
        description: `Structured outcome: ${CASE_OUTCOMES.join(' | ')} (default: completed).`,
      },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(args: { summary: string; outcome?: string }, exec?: ExecLike) {
      const sid = sessionIdOf(exec)
      const active = getBoundCase(sid)
      if (!active) return 'No active case bound to this session.'
      const outcome = (args.outcome?.trim() || 'completed') as CaseOutcome
      try {
        const closed = await closeCase(active.dir, args.summary ?? '', outcome)
        unbindCase(sid)
        return `Case closed: ${closed.name} [${closed.status}] — ${closed.summary || '(no summary)'}\nReport written to ${active.dir}/report.md`
      } catch (error) {
        return `REJECTED — ${error instanceof Error ? error.message : String(error)}`
      }
    },
  }))
}
