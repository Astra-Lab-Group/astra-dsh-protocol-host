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
 */

import { MappingStore, ProtocolHost } from './host.ts'
import type { ProtocolHostOptions } from './host.ts'
import type { ProtocolHostContract, SessionBackend, TurnResult } from './types.ts'

export type { ProtocolHostOptions }

/** The minimal structural surface this plugin consumes from the runtime. */
export interface HarnessContext {
  /** Injected services; the runtime checks this list at mount. */
  readonly inject?: string[]
  readonly sessions: {
    create(): Promise<{ id?: string | number; sessionId?: string | number }>
    sessions?: { getSnapshot?(): Array<Record<string, unknown>> }
    close(sessionId: string): Promise<void>
    prompt?(sessionId: string, message: string): Promise<void>
    cancel?(sessionId: string): Promise<void>
    delete?(sessionId: string): Promise<void>
  }
  readonly remote: {
    session(id: string): { selectModel?(model: { provider: string; model: string; reasoningEffort: string }): Promise<void> } | undefined
  }
}

export const inject = ['sessions', 'remote', 'remote.session']

/** Structural view of the harness session layer, bound once per mount. */
class HarnessSessionBackend implements SessionBackend {
  readonly #sessions: HarnessContext['sessions']
  readonly #remote: HarnessContext['remote']

  constructor(sessions: HarnessContext['sessions'], remote: HarnessContext['remote']) {
    this.#sessions = sessions
    this.#remote = remote
  }

  async createSession(): Promise<string> {
    const session = await this.#sessions.create()
    return String(session.id ?? session.sessionId)
  }

  async listSessions(): Promise<Array<{ sessionId: string; title?: string; updatedAt?: number }>> {
    const snapshot = this.#sessions.sessions?.getSnapshot?.() ?? []
    return snapshot.map(entry => ({
      sessionId: String(entry.id ?? entry.sessionId),
      title: entry.title as string | undefined,
      updatedAt: entry.updatedAt as number | undefined,
    }))
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.#sessions.close(sessionId)
  }

  async prompt(sessionId: string, message: string): Promise<TurnResult> {
    // Integration note: the real wiring (agent.send + whenIdle +
    // deriveMessages) lands with the A2A/ACP adapter adoption; until then the
    // structural surface has no turn result, so the placeholder reports a
    // completed turn without text.
    const outcome = await this.#sessions.prompt?.(sessionId, message)
    if (outcome && typeof outcome === 'object' && 'state' in outcome) return outcome as TurnResult
    return { state: 'completed' }
  }

  async cancel(sessionId: string): Promise<void> {
    await this.#sessions.cancel?.(sessionId)
  }

  async delete(sessionId: string): Promise<void> {
    await this.#sessions.delete?.(sessionId)
  }

  async selectModel(sessionId: string, model: { provider: string; model: string; reasoningEffort: string }): Promise<void> {
    await this.#remote.session(sessionId)?.selectModel?.(model)
  }
}

export interface ProtocolHostPluginOptions extends Omit<ProtocolHostOptions, 'backend'> {}

/**
 * Plugin body. Returns the mounted host; adapters call `host.registerAdapter`.
 * The mapping file must live in plugin-owned persistent storage.
 */
export function apply(ctx: HarnessContext, options: ProtocolHostPluginOptions): ProtocolHostContract {
  const backend: SessionBackend = new HarnessSessionBackend(ctx.sessions, ctx.remote)
  const store = MappingStore.loadSync({ file: options.file })
  return new ProtocolHost(backend, store)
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
