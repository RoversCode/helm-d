// Single read-only `toolbox` tool for discovering curated security CLIs,
// probing local PATH availability, and returning OS-matched install/usage hints.

import { defineTool } from '@deepseek-ai/dsh-tools'
import { filterCatalog, type ToolCatalogEntry } from '../toolbox/catalog.js'
import { probeCatalog, probeCommand } from '../toolbox/health.js'

function pickInstallHint(entry: ToolCatalogEntry): string {
  const h = entry.install
  if (process.platform === 'darwin') return h.brew ?? h.pip ?? h.go ?? h.cargo ?? h.url ?? ''
  if (process.platform === 'win32') return h.winget ?? h.pip ?? h.go ?? h.cargo ?? h.url ?? ''
  return h.apt ?? h.pip ?? h.go ?? h.cargo ?? h.brew ?? h.url ?? ''
}

export function registerToolboxTools(ctx: any): void {
  ctx.tools.register(defineTool({
    name: 'toolbox',
    description:
      'Discover curated external security CLIs across web/native/mobile/protocol/malware/code/ai domains, ' +
      'probe local availability on PATH, and get cross-platform install commands and usage templates.',
    parameters: {
      query: { type: 'string', description: 'Optional keyword or binary name to filter/probe (e.g. "frida", "apk", "nuclei").' },
      domain: { type: 'string', description: 'Optional domain filter: web | native | mobile | protocol | malware | code | ai.' },
      probe: { type: 'boolean', description: 'Probe local PATH availability (default: true).' },
    },
    output: { schema: { type: 'string' }, render: (_a: unknown, v: string) => [{ type: 'text', text: v }] },
    async execute(args: { query?: string; domain?: string; probe?: boolean }) {
      const shouldProbe = args.probe !== false
      const matches = filterCatalog(args.query, args.domain)

      if (matches.length === 0) {
        const q = args.query?.trim() ?? ''
        if (q && shouldProbe && !/\s/.test(q)) {
          const direct = probeCommand(q)
          return direct.installed
            ? `"${q}" is not in the curated catalog, but IS installed on PATH: ${direct.binPath}`
            : `"${q}" is not in the curated catalog and was not found on PATH.`
        }
        return 'No catalog tools matched. Domains: web, native, mobile, protocol, malware, code, ai.'
      }

      const items = shouldProbe
        ? probeCatalog(matches)
        : matches.map((entry) => ({ ...entry, installed: false, binPath: undefined as string | undefined }))

      return items.map((entry) => {
        const status = shouldProbe
          ? (entry.installed ? `installed (${entry.binPath})` : 'not installed')
          : `bin: ${entry.bin}`
        const install = pickInstallHint(entry)
        return [
          `- ${entry.id} [${entry.domain}] — ${entry.description}`,
          `  status: ${status}`,
          `  usage: ${entry.usage}`,
          ...(install && !entry.installed ? [`  install: ${install}`] : []),
        ].join('\n')
      }).join('\n')
    },
  }))
}
