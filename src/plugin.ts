/**
 * Astra Harness Protocol Host — cordis plugin entry.
 *
 * Zero build-time dependencies: the harness surface is described structurally
 * here and provided by the host process at runtime. This keeps the package
 * installable outside the upstream monorepo and honours the hard rule that the
 * host never imports harness internals.
 *
 * The session backend is bound once in the plugin body, in the plugin's own
 * context, where the inject list is satisfied; slot-render callers from other
 * plugins' scopes must never reach through (see the astra-harness
 * model-selection fix for that failure mode).
 *
 * The backend owns the whole harness interaction: creation payload mapping
 * (cwd, preset, model, title, workspace), the turn machinery (followup,
 * quiescence, turn correlation, reply derivation), teardown and deletion.
 * Adapters see only the control plane (see `docs/design/protocol-host.md`:
 * the host requires the upstream session AND agent services, and `prompt`
 * resolves at the turn's terminal state).
 */

import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { MappingStore, ProtocolHost } from './host.ts'
import type { ProtocolHostOptions } from './host.ts'
import type { ProtocolHostContract, SessionBackend, SessionCreateOptions, TurnResult } from './types.ts'

export type { ProtocolHostOptions }

/** The slice of a harness session the backend reads. */
/** Cordis plugin name; the returned host is exposed as this service. */
export const name = 'protocolHost'

export interface HarnessSessionLike {
  readonly id: string | number
  readonly seq: number
  /** Derived message log; the reply derivation reads it after a turn settles. */
  deriveMessages?(): Array<{ role: string; content: Array<{ type: string; text?: string }> }>
}

/** The minimum surface of a harness Agent the backend drives. */
export interface HarnessAgentLike {
  readonly session: HarnessSessionLike
  /** Lifecycle state; the backend settles only while `idle`. */
  readonly status: 'idle' | 'running'
  followup(message: HarnessUserMessage): void
  cancel(options: { kind: string }): void
  whenIdle(): Promise<void>
}

export interface HarnessAgentHandleLike {
  readonly agent: HarnessAgentLike
  dispose(): Promise<void>
}

/** A plain user message; the harness accepts the frozen shape (see the A2A precedent). */
export interface HarnessUserMessage {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly { type: string; text?: string }[]
  readonly source: { kind: string }
}

type SessionEventLike = { type: string; data: Record<string, unknown> }

/** The harness services this backend consumes, all structural. */
export interface HarnessContext {
  /** Injected services; the runtime checks this list at mount. */
  readonly inject?: string[]
  /** Subscribe to harness events; the turn machinery correlates turns by them. */
  on?(event: string, listener: (payload: object) => void): void
  readonly agents: {
    create(options: {
      sessionId: string
      meta: { cwd: string; agentPreset?: string }
      setup?: (agentCtx: unknown) => Promise<void>
      agentOptions?: { provider?: string; model?: string; reasoningEffort?: string }
    }): Promise<HarnessAgentHandleLike>
    resume(options: {
      resumeSessionId: string
      agentOptions?: { provider?: string; model?: string; reasoningEffort?: string }
    }): Promise<HarnessAgentHandleLike>
  }
  readonly sessions: {
    /** Durability flush; a never-flushed session has no header and is unlistable. */
    flush(session: HarnessSessionLike): Promise<unknown>
    /** Rewind to an inclusive event seq; present only when the fork is installed. */
    rewind?(sessionId: string, fromSeq: number): string
    sessions?: { getSnapshot?(): Array<Record<string, unknown>> }
  }
  readonly remote: {
    session(id: string): { selectModel?(model: { provider: string; model: string; reasoningEffort: string }): Promise<void> } | undefined
  }
  /** Optional services, resolved by name; every one degrades gracefully. */
  get?(name: string): unknown
  /** Publish a service under a name (cordis ). */
  provide?(name: string, value: unknown): void
}

export const inject = ['agents', 'sessions']

/** Per-session live state owned by the backend. */
interface LiveSession {
  readonly handle: HarnessAgentHandleLike
  /** Turn number of the prompt in flight, learned from the inbox claim or `turn/start`. */
  turn: number | undefined
  /** Terminal reason recorded by the matching `turn/end`. */
  endReason: { kind: string; message?: string } | undefined
  /** Assistant text collected for the turn in flight. */
  reply: string[]
  /** Set by `cancel`; a cancelled turn reports `cancelled` regardless of the reason. */
  cancelled: boolean
  /** Whether a prompt is in flight; a second concurrent prompt is refused. */
  busy: boolean
}

/**
 * Structural view of the harness session layer, bound once per mount.
 *
 * Creation payload vocabulary (the Host forwards it without interpreting):
 * `sessionId` (caller-chosen harness id), `cwd`, `agentPreset`,
 * `agentOptions` (`provider`/`model`/`reasoningEffort`), `title`,
 * `workspace`. Everything is best-effort except the cwd, which the harness
 * storage keys directories off.
 */
/** The workspace registry this plugin consumes, reduced to the one call it makes. */
interface WorkspaceService {
  create(path: string, title?: string): Promise<{ id: string; attachSession(sessionId: string): Promise<void> }>
}

/** The subagent service this plugin consumes, reduced to what it drives. */
interface SubagentService {
  waitForChildren(agent: HarnessAgentLike): Promise<boolean>
  drainDescendants(parents: readonly HarnessAgentLike[]): Promise<void>
}

export class HarnessSessionBackend implements SessionBackend {
  readonly #ctx: HarnessContext
  readonly #live = new Map<string, LiveSession>()

  constructor(ctx: HarnessContext) {
    this.#ctx = ctx
    ctx.on?.('session/event', ((session: HarnessSessionLike, event: SessionEventLike) => {
      this.onSessionEvent(session, event)
    }) as unknown as (payload: object) => void)
    ctx.on?.('agent/inbox/claimed', ((payload: { agent: HarnessAgentLike; message: { id: string | number }; turn: number }) => {
      this.onInboxClaimed(payload)
    }) as unknown as (payload: object) => void)
    ctx.on?.('agent/error', ((payload: { agent?: HarnessAgentLike; error: unknown }) => {
      this.onAgentError(payload)
    }) as unknown as (payload: object) => void)
  }

  async createSession(options?: SessionCreateOptions): Promise<string> {
    const payload: Record<string, unknown> = options ?? {}
    const cwd = typeof payload.cwd === 'string' && isAbsolute(payload.cwd) ? payload.cwd : process.cwd()
    const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.length > 0
      ? payload.sessionId
      : randomUUID()
    const presetName = typeof payload.agentPreset === 'string' && payload.agentPreset.length > 0
      ? payload.agentPreset
      : undefined
    const agentOptions = isAgentOptions(payload.agentOptions) ? payload.agentOptions : undefined
    const presets = presetName !== undefined ? this.#presets() : undefined
    if (presetName !== undefined && presets === undefined) {
      // The preset join is mandatory: without it the session publishes against
      // the empty global layer and has NO tools/prompt (verified failure mode).
      throw new Error(`protocol host: the agentPresets service is missing, preset ${presetName} cannot be mounted`)
    }
    // resolve() validates existence up front; mount() takes the preset ID
    // string (the registry re-resolves internally), never the resolved object.
    if (presets !== undefined) await presets.resolve(presetName as string)
    const meta: { cwd: string; agentPreset?: string } = { cwd }
    if (presetName !== undefined) meta.agentPreset = presetName

    let handle: HarnessAgentHandleLike
    try {
      handle = await this.#ctx.agents.create({
        sessionId,
        meta,
        // The harness treats a returned object as a setup commit ({commit()});
        // mount()'s AgentPreset is not one — await and discard, return void.
        ...(presets === undefined
          ? {}
          : { setup: async (agentCtx: unknown) => { await presets.mount(agentCtx, presetName) } }),
        ...(agentOptions !== undefined ? { agentOptions } : {}),
      })
    } catch (error: unknown) {
      // dsh create() rejects when the id is taken (also after a restart, where
      // the session is persisted); fall back to re-attaching, as the A2A
      // executor did. Wording varies by version.
      if (!/already|persisted|exists/i.test(String((error as Error).message))) throw error
      handle = await this.#ctx.agents.resume({
        resumeSessionId: sessionId,
        ...(agentOptions !== undefined ? { agentOptions } : {}),
      })
    }
    const live: LiveSession = { handle, turn: undefined, endReason: undefined, reply: [], cancelled: false, busy: false }
    this.#live.set(sessionId, live)
    // Materialise the empty log now. Without this header the session does not
    // exist on disk, so `session/list` cannot see it and a client that
    // disconnects before its first prompt loses the conversation entirely.
    await this.#ctx.sessions.flush(handle.agent.session)
    // Best-effort cosmetics and grouping; neither blocks a turn.
    if (typeof payload.title === 'string' && payload.title.length > 0) {
      try { await this.#title()?.rename(handle.agent.session, payload.title) } catch { /* cosmetic */ }
    }
    if (typeof payload.workspace === 'string' && payload.workspace.length > 0) {
      try {
        const registry = this.#workspaces()
        if (registry !== undefined) {
          const ws = await registry.create(cwd, payload.workspace)
          await ws.attachSession(sessionId)
        }
      } catch { /* grouping is cosmetic */ }
    }
    return sessionId
  }

  async prompt(sessionId: string, message: string): Promise<TurnResult> {
    if (typeof message !== 'string' || message.length === 0) {
      throw new Error('protocol host: prompt message is required')
    }
    const live = await this.#materialise(sessionId)
    if (live.busy) throw new Error(`a prompt is already in flight for this session: ${sessionId}`)
    live.busy = true
    live.turn = undefined
    live.endReason = undefined
    live.reply = []
    live.cancelled = false
    try {
      live.handle.agent.followup(Object.freeze({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: message }],
        source: { kind: 'plugin:protocol-host' },
      }) as HarnessUserMessage)
      await this.#quiesce(live)
      if (live.cancelled) return { state: 'cancelled' }
      // Read through a local: the event handlers mutate `live` across awaits.
      const endReason = live.endReason as { kind: string } | undefined
      const kind = endReason?.kind
      if (kind === 'error') {
        const failure = endReason as { kind: string; message?: string }
        return {
          state: 'failed',
          ...(failure.message !== undefined ? { errorMessage: failure.message } : {}),
          ...(replyText(live) !== undefined ? { replyText: replyText(live) } : {}),
        }
      }
      const text = replyText(live)
      return {
        state: kind === 'max-tokens' ? 'max_tokens' : kind === 'aborted' ? 'cancelled' : 'completed',
        ...(text !== undefined ? { replyText: text } : {}),
      }
    } finally {
      live.busy = false
    }
  }

  async cancel(sessionId: string): Promise<void> {
    const live = this.#live.get(sessionId)
    if (live === undefined) return
    live.cancelled = true
    live.handle.agent.cancel({ kind: 'user' })
  }

  async closeSession(sessionId: string): Promise<void> {
    const live = this.#live.get(sessionId)
    if (live === undefined) return
    this.#live.delete(sessionId)
    await this.#teardown(live)
  }

  /**
   * Delete a stored session's persistence artifacts. A live session is torn
   * down first, so a delete can never race a write handle; unknown ids
   * resolve without effect. Requires the runtime persistence surface to
   * expose delete.
   */
  async delete(sessionId: string): Promise<void> {
    const live = this.#live.get(sessionId)
    if (live !== undefined) {
      this.#live.delete(sessionId)
      await this.#teardown(live)
    }
    const persistence = this.#persistence()
    if (typeof persistence?.delete !== 'function') {
      throw new Error(`protocol host: the runtime persistence surface has no delete (session ${sessionId})`)
    }
    await persistence.delete(sessionId)
  }

  async rewind(sessionId: string, fromSeq: number): Promise<string> {
    const sessions = this.#ctx.sessions as { rewind?(id: string, seq: number): string }
    if (typeof sessions.rewind !== 'function') {
      throw new Error('protocol host: the runtime session service has no rewind operation')
    }
    return sessions.rewind(sessionId, fromSeq)
  }

  async listSessions(): Promise<Array<{ sessionId: string; title?: string; updatedAt?: number }>> {
    const snapshot = this.#ctx.sessions.sessions?.getSnapshot?.() ?? []
    return snapshot.map(entry => ({
      sessionId: String(entry.id ?? entry.sessionId),
      ...(entry.title === undefined ? {} : { title: entry.title as string }),
      ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt as number }),
    }))
  }

  async selectModel(sessionId: string, model: { provider: string; model: string; reasoningEffort: string }): Promise<void> {
    // The remote surface is a client-plane service; a bare host process does
    // not have one, so model selection degrades to an explicit failure rather
    // than a silent no-op. Sessions created through the backend still carry a
    // model: the creation payload maps onto the agent's agentOptions.
    const remote = this.#ctx.get?.('remote') as HarnessContext['remote'] | undefined
    const session = remote?.session(sessionId)
    if (session?.selectModel === undefined) {
      throw new Error('protocol host: model selection is unavailable in this composition (no remote surface)')
    }
    await session.selectModel(model)
  }

  // ---- event handlers: the turn machinery's input side ----

  onSessionEvent(session: HarnessSessionLike, event: SessionEventLike): void {
    const live = this.#live.get(String(session.id))
    if (live === undefined) return
    if (event.type === 'turn/start') {
      // The inbox claim normally reports the turn number first; this covers a
      // harness that starts the turn before the claim is observed.
      if (live.turn === undefined && typeof event.data.turn === 'number') live.turn = event.data.turn
      return
    }
    if (event.type === 'turn/end') {
      if (live.turn === event.data.turn) {
        const reason = event.data.reason as { kind?: string; error?: { message?: string } } | undefined
        live.endReason = reason === undefined
          ? undefined
          : {
            kind: String(reason.kind),
            ...(reason.kind === 'error' ? { message: String(reason.error?.message ?? 'unknown error') } : {}),
          }
      }
      return
    }
    if (event.type !== 'assistant/message') return
    if (live.turn !== undefined && event.data.turn !== live.turn) return
    const content = (event.data.message as { content?: Array<{ type: string; text?: string }> } | undefined)?.content
    if (content === undefined) return
    for (const block of content) {
      if (block.type === 'text' && typeof block.text === 'string') live.reply.push(block.text)
    }
  }

  onInboxClaimed(payload: { agent: HarnessAgentLike; message: { id: string | number }; turn: number }): void {
    for (const live of this.#live.values()) {
      if (live.handle.agent !== payload.agent) continue
      if (live.turn === undefined) live.turn = payload.turn
    }
  }

  onAgentError(payload: { agent?: HarnessAgentLike; error: unknown }): void {
    const message = String(payload.error)
    for (const live of this.#live.values()) {
      if (payload.agent !== undefined && live.handle.agent !== payload.agent) continue
      if (!live.busy) continue
      // A failure here is not a turn outcome: the harness reports it on its
      // own channel, and without it the prompt would settle as `cancelled`
      // and hide a real fault behind an ordinary-looking state.
      live.endReason = { kind: 'error', message }
    }
  }

  // ---- internals ----

  /** Wait for quiescence: idle at a stable sequence number, descendants drained. */
  async #quiesce(live: LiveSession): Promise<void> {
    const agent = live.handle.agent
    const subagents = this.#subagents()
    for (;;) {
      const seq = agent.session.seq
      await agent.whenIdle()
      if (live.cancelled) return
      const children = await subagents?.waitForChildren(agent)
      if (live.cancelled) return
      if (children === true || agent.status !== 'idle' || agent.session.seq !== seq) continue
      return
    }
  }

  /** Release the agent: child-first drain, durability flush, then dispose. */
  async #teardown(live: LiveSession): Promise<void> {
    const failures: unknown[] = []
    const subagents = this.#subagents()
    try {
      await subagents?.drainDescendants([live.handle.agent])
    } catch (error: unknown) {
      failures.push(error)
    }
    await live.handle.agent.whenIdle()
    try {
      await this.#ctx.sessions.flush(live.handle.agent.session)
    } catch (error: unknown) {
      failures.push(error)
    }
    await live.handle.dispose()
    if (failures.length > 0) throw new AggregateError(failures, 'protocol host: session teardown failed')
  }

  /** Attach to a mapped-but-not-live session before its first prompt. */
  async #materialise(sessionId: string): Promise<LiveSession> {
    const existing = this.#live.get(sessionId)
    if (existing !== undefined) return existing
    const persistence = this.#persistence()
    const persisted = await persistence?.stat?.(sessionId)
    const header = (persisted as { header?: { origin?: string } } | undefined)?.header
    if (persisted === undefined || header?.origin === 'subagent') {
      throw new Error(`protocol host: session is not resumable: ${sessionId}`)
    }
    // A resumed session must still carry a model: the harness does not inherit
    // one from the default selection on resume, so consult agentDefaultModel
    // when the caller supplied no agentOptions of its own.
    const defaults = this.#defaultModel()
    const handle = await this.#ctx.agents.resume({
      resumeSessionId: sessionId,
      ...(defaults !== undefined ? { agentOptions: defaults } : {}),
    })
    const live: LiveSession = { handle, turn: undefined, endReason: undefined, reply: [], cancelled: false, busy: false }
    this.#live.set(sessionId, live)
    return live
  }

  /** The composition's default model selection, as agentOptions for resume. */
  #defaultModel(): { provider: string; model: string; reasoningEffort?: string } | undefined {
    const svc = this.#ctx.get?.('agentDefaultModel') as {
      currentSelection?: () => { provider?: string; model?: string; reasoningEffort?: string } | undefined
    } | undefined
    const selection = typeof svc?.currentSelection === 'function' ? svc.currentSelection() : undefined
    if (selection?.provider === undefined || selection.model === undefined) return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort !== undefined ? { reasoningEffort: selection.reasoningEffort } : {}),
    }
  }

  #presets(): { resolve(name: string): Promise<unknown>; mount(agentCtx: unknown, preset: unknown): Promise<void> } | undefined {
    const svc = this.#ctx.get?.('agentPresets') as { resolve?: unknown; mount?: unknown } | undefined
    return typeof svc?.resolve === 'function' && typeof svc.mount === 'function'
      ? {
        resolve: name => (svc.resolve as (n: string) => Promise<unknown>)(name),
        mount: (c, p) => (svc.mount as (c: unknown, p: unknown) => Promise<void>)(c, p),
      }
      : undefined
  }

  #title(): { rename(session: HarnessSessionLike, title: string): Promise<unknown> } | undefined {
    const svc = this.#ctx.get?.('sessionTitle') as { rename?: unknown } | undefined
    return typeof svc?.rename === 'function'
      ? { rename: (s, t) => (svc.rename as (s: HarnessSessionLike, t: string) => Promise<unknown>)(s, t) }
      : undefined
  }

  #workspaces(): WorkspaceService | undefined {
    const svc = this.#ctx.get?.('workspaceRegistry') as { create?: unknown } | undefined
    return typeof svc?.create === 'function'
      ? {
        create: (path, title) => (svc.create as WorkspaceService['create'])(path, title),
      }
      : undefined
  }

  #subagents(): SubagentService | undefined {
    const svc = this.#ctx.get?.('subagents') as { waitForChildren?: unknown; drainDescendants?: unknown } | undefined
    return typeof svc?.waitForChildren === 'function' && typeof svc?.drainDescendants === 'function'
      ? {
        waitForChildren: agent => (svc.waitForChildren as (a: HarnessAgentLike) => Promise<boolean>)(agent),
        drainDescendants: parents => (svc.drainDescendants as (p: readonly HarnessAgentLike[]) => Promise<void>)(parents),
      }
      : undefined
  }

  #persistence(): { stat?(id: string): Promise<unknown>; delete?(id: string): Promise<void> } | undefined {
    return this.#ctx.get?.('sessionPersistence') as { stat?(id: string): Promise<unknown>; delete?(id: string): Promise<void> } | undefined
  }
}

function isAgentOptions(value: unknown): value is { provider?: string; model?: string; reasoningEffort?: string } {
  return typeof value === 'object' && value !== null && ('provider' in value || 'model' in value)
}

function replyText(live: LiveSession): string | undefined {
  const text = live.reply.join('').trim()
  if (text.length > 0) return text
  // Fall back to the session's derived message log — the derivation the A2A
  // reference implementation used; the event stream is not guaranteed to have
  // delivered every assistant block to this backend's listener.
  const history = live.handle.agent.session.deriveMessages?.() ?? []
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]
    if (message === undefined || message.role !== 'assistant') continue
    const part = (message.content ?? [])
      .map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
      .filter(Boolean)
      .join('\n')
      .trim()
    if (part.length > 0) return part
  }
  return undefined
}

export interface ProtocolHostPluginOptions extends Omit<ProtocolHostOptions, 'backend' | 'file'> {
  /**
   * Absolute path of the durable mapping file. Defaults to
   * `$DSH_HOME/protocol-host/mappings.json` (`~/.dsh` when `DSH_HOME` is unset)
   * so a bundle can mount the row with no configuration and still keep its
   * mapping in the harness home rather than the working directory.
   */
  readonly file?: string
}

/** The harness home, following the same rule as `@deepseek-ai/dsh-home-paths`. */
function dshHome(): string {
  const configured = process.env.DSH_HOME
  if (configured !== undefined && configured !== '') return configured
  return join(homedir(), '.dsh')
}

/**
 * Plugin body. Returns the mounted host; adapters call `host.registerAdapter`.
 * The mapping file must live in plugin-owned persistent storage.
 */
export function apply(
  ctx: HarnessContext,
  options: ProtocolHostPluginOptions = {},
): ProtocolHostContract {
  const backend: SessionBackend = new HarnessSessionBackend(ctx)
  const file = options.file ?? join(dshHome(), 'protocol-host', 'mappings.json')
  const store = MappingStore.loadSync({ file })
  const host = new ProtocolHost(backend, store)
  // Publish under the contracted service name; adapters resolve
  //  from the composition, exactly like any harness service.
  ctx.provide?.('protocolHost', host)
  return host
}

export { MappingStore, ProtocolHost, UnknownSessionError } from './host.ts'
export type {
  AdapterRegistration,
  ExternalSessionKey,
  MappingRecord,
  ModelSelection,
  ProtocolAdapter,
  ProtocolHostContract,
  PromptRequest,
  SessionBackend,
  SessionCreateOptions,
  TurnResult,
} from './types.ts'
