// Session event-log seam — version-safe reader for host session events
// (`snapshotEvents()` on dsh >= 0.1.2-alpha.4, with fallback to legacy `events`).

export interface SessionLike {
  snapshotEvents?: () => readonly unknown[]
  events?: readonly unknown[]
  id?: string
  header?: { delegationDepth?: number; cwd?: string }
}

export interface AgentLike {
  id?: string
  cwd?: string
  workspace?: string
  session?: SessionLike
}

export const USER_MESSAGE = 'user/message'
export const ASSISTANT_MESSAGE = 'assistant/message'
export const TOOL_CALL = 'tool/call'

const warned = new Set<string>()

function warnOnce(key: string, message: string): void {
  if (warned.has(key)) return
  warned.add(key)
  console.warn(`[helmd] ${message}`)
}

/** Read the agent's session event log, oldest first. */
export function sessionEvents(agent: AgentLike | undefined, scope: string): readonly unknown[] {
  const session = agent?.session
  if (session == null) return []
  if (typeof session.snapshotEvents === 'function') {
    try {
      const events = session.snapshotEvents()
      if (Array.isArray(events)) return events
      warnOnce(`${scope}:shape`, `${scope}: session.snapshotEvents() did not return an array`)
      return []
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      warnOnce(`${scope}:throw`, `${scope}: session.snapshotEvents() failed (${msg})`)
      return []
    }
  }
  if (Array.isArray(session.events)) return session.events
  warnOnce(`${scope}:no-accessor`, `${scope}: host session exposes neither snapshotEvents() nor events`)
  return []
}

function blockText(block: unknown): string {
  if (typeof block === 'string') return block
  const text = (block as { text?: unknown } | null)?.text
  return typeof text === 'string' ? text : ''
}

/** Extract plain text from a session message event. */
export function eventText(event: unknown): string {
  const content = (event as { data?: { message?: { content?: unknown } } } | undefined)?.data?.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(blockText).filter(Boolean).join('\n')
}

/**
 * Operator input still awaiting its first assistant response. Handles both
 * committed `user/message` events and inbox-spliced messages on newer hosts.
 */
export function openUserTurn(events: readonly unknown[]): { text: string; atEventCount: number } | undefined {
  const queues = new Map<string, unknown[]>()
  let open: { text: string; atEventCount: number } | undefined
  const operatorText = (message: unknown): string | undefined => {
    const source = (message as { source?: { kind?: string } } | null)?.source
    if (source !== undefined && source.kind !== 'user') return undefined
    const text = eventText({ data: { message } })
    return text || undefined
  }
  for (let index = 0; index < events.length; index++) {
    const event = events[index] as { type?: string; data?: Record<string, unknown> } | undefined
    if (event?.type === ASSISTANT_MESSAGE) {
      open = undefined
    } else if (event?.type === USER_MESSAGE) {
      const text = operatorText(event.data?.message)
      if (text !== undefined) open = { text, atEventCount: index + 1 }
    } else if (event?.type === 'agent/inbox/spliced') {
      const data = event.data ?? {}
      const target = String(data.target ?? '')
      const queue = queues.get(target) ?? []
      const inserted = Array.isArray(data.inserted) ? data.inserted : []
      const start = typeof data.start === 'number' ? data.start : 0
      const removed = queue.splice(start, typeof data.removedCount === 'number' ? data.removedCount : 0, ...inserted)
      queues.set(target, queue)
      if (data.outcome !== 'canceled') {
        const texts = removed.map(operatorText).filter((text): text is string => text !== undefined)
        if (texts.length > 0) open = { text: texts.join('\n'), atEventCount: index + 1 }
      }
    }
  }
  return open
}
