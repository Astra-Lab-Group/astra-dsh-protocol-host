/**
 * The Protocol Host service: one mapping, six operations, no opinions about
 * wire protocols (see `docs/design/protocol-host.md` in the astra-harness
 * repository for the boundary and the non-goals).
 */

import type {
  AdapterRegistration,
  ExternalSessionKey,
  ListedSession,
  MappingRecord,
  ModelSelection,
  PromptRequest,
  ProtocolAdapter,
  ProtocolHostContract,
  SessionBackend,
  SessionCreateOptions,
  TurnResult,
} from './types.ts'
import { MappingStore, type MappingStoreOptions } from './mapping-store.ts'

export interface ProtocolHostOptions extends MappingStoreOptions {
  /** The harness session layer, already bound by the plugin's own inject. */
  readonly backend: SessionBackend
}

/** Thrown when an operation names a mapping that does not exist. */
export class UnknownSessionError extends Error {
  constructor(protocol: string, externalId: string) {
    super(`protocol host: no session mapped for ${protocol}:${externalId}`)
    this.name = 'UnknownSessionError'
  }
}

export class ProtocolHost implements ProtocolHostContract {
  readonly #backend: SessionBackend
  readonly #store: MappingStore
  readonly #adapters = new Map<string, ProtocolAdapter>()
  readonly #factories = new Map<
    string,
    (firstPrompt?: string) => SessionCreateOptions | Promise<SessionCreateOptions>
  >()

  constructor(backend: SessionBackend, store: MappingStore) {
    this.#backend = backend
    this.#store = store
  }

  /** Async factory; the sync cordis path uses the public constructor with `MappingStore.loadSync`. */
  static async create(options: ProtocolHostOptions): Promise<ProtocolHost> {
    const store = await MappingStore.load(options)
    return new ProtocolHost(options.backend, store)
  }

  /**
   * Register one adapter. The adapter's `apply` runs immediately with the
   * contract view; adapters registered twice under one id are a programmer
   * error and throw. An optional session factory supplies the harness-specific
   * creation payload for brand-new sessions — the Host never interprets it.
   */
  registerAdapter(adapter: ProtocolAdapter, registration?: AdapterRegistration): void {
    if (this.#adapters.has(adapter.id)) throw new Error(`protocol host: adapter ${adapter.id} registered twice`)
    this.#adapters.set(adapter.id, adapter)
    if (registration?.sessionFactory) this.#factories.set(adapter.id, registration.sessionFactory)
    adapter.apply(this)
  }

  async ensureSession(
    key: ExternalSessionKey,
    firstPrompt?: string,
    createOptionsOverride?: SessionCreateOptions,
  ): Promise<string> {
    assertKey(key)
    const existing = this.#store.get(key.protocol, key.externalId)
    if (existing !== undefined) return existing.sessionId
    // An explicit per-call payload wins: it comes from the wire request, and
    // the factory only knows what the adapter configured at registration.
    const factory = createOptionsOverride === undefined ? this.#factories.get(key.protocol) : undefined
    const createOptions = createOptionsOverride ?? (factory ? await factory(firstPrompt) : undefined)
    const sessionId = await this.#backend.createSession(createOptions)
    const now = new Date().toISOString()
    const record: MappingRecord = {
      protocol: key.protocol,
      externalId: key.externalId,
      sessionId,
      createdAt: now,
      lastActiveAt: now,
    }
    await this.#store.put(record)
    return sessionId
  }

  async listSessions(
    options: { protocol: string; all?: boolean },
  ): Promise<ListedSession[]> {
    assertProtocol(options.protocol)
    const records = this.#store.list(options.all ? undefined : options.protocol)
    const sessions = await this.#backend.listSessions()
    const byId = new Map(sessions.map(session => [session.sessionId, session]))
    // One declared shape: a record whose session is gone keeps the mapping and
    // simply carries no title, rather than becoming a different object type.
    return records.map((record) => {
      const session = byId.get(record.sessionId)
      return {
        ...record,
        ...(session?.title === undefined ? {} : { title: session.title }),
        ...(session?.updatedAt === undefined ? {} : { updatedAt: session.updatedAt }),
      }
    })
  }

  async closeSession(key: ExternalSessionKey): Promise<void> {
    assertKey(key)
    const record = this.#store.get(key.protocol, key.externalId)
    if (record === undefined) return
    await this.#backend.closeSession(record.sessionId)
    await this.#store.delete(key.protocol, key.externalId)
  }

  /**
   * Delete the session's persistence artifacts and drop the mapping. An
   * active turn is settled by the caller first (close, or let the turn end);
   * an unknown key resolves without effect.
   */
  async deleteSession(key: ExternalSessionKey): Promise<void> {
    assertKey(key)
    const record = this.#store.get(key.protocol, key.externalId)
    if (record === undefined) return
    await this.#backend.delete(record.sessionId)
    await this.#store.delete(key.protocol, key.externalId)
  }

  async rewind(key: ExternalSessionKey, fromSeq: number): Promise<{ sessionId: string; previousSessionId: string }> {
    assertKey(key)
    if (!Number.isInteger(fromSeq) || fromSeq < 0) {
      throw new Error('protocol host: rewind needs a non-negative integer seq')
    }
    const record = this.#requireRecord(key)
    const previousSessionId = record.sessionId
    const sessionId = await this.#backend.rewind(previousSessionId, fromSeq)
    await this.#store.put({ ...record, sessionId, lastActiveAt: new Date().toISOString() })
    return { sessionId, previousSessionId }
  }

  async prompt(key: ExternalSessionKey, request: PromptRequest): Promise<TurnResult> {
    assertKey(key)
    if (typeof request.message !== 'string' || request.message.length === 0) {
      throw new Error('protocol host: prompt message is required')
    }
    const record = this.#requireRecord(key)
    const result = await this.#backend.prompt(record.sessionId, request.message)
    await this.#touch(record)
    return result
  }

  async cancel(key: ExternalSessionKey): Promise<void> {
    assertKey(key)
    const record = this.#store.get(key.protocol, key.externalId)
    if (record === undefined) return
    await this.#backend.cancel(record.sessionId)
    await this.#touch(record)
  }

  async selectModel(key: ExternalSessionKey, model: ModelSelection): Promise<void> {
    assertKey(key)
    for (const field of [model.provider, model.model, model.reasoningEffort]) {
      if (typeof field !== 'string' || field.length === 0) {
        throw new Error('protocol host: selectModel requires provider, model and reasoningEffort')
      }
    }
    const record = this.#requireRecord(key)
    await this.#backend.selectModel(record.sessionId, { ...model })
    await this.#touch(record)
  }

  /** Refresh the activity time; a future session sweeper filters on it. */
  async #touch(record: MappingRecord): Promise<void> {
    await this.#store.put({ ...record, lastActiveAt: new Date().toISOString() })
  }

  #requireRecord(key: ExternalSessionKey): MappingRecord {
    const record = this.#store.get(key.protocol, key.externalId)
    if (record === undefined) throw new UnknownSessionError(key.protocol, key.externalId)
    return record
  }
}

function assertKey(key: ExternalSessionKey): void {
  assertProtocol(key?.protocol)
  if (typeof key.externalId !== 'string' || key.externalId.length === 0) {
    throw new Error('protocol host: externalId is required')
  }
}

function assertProtocol(protocol: string): void {
  if (typeof protocol !== 'string' || protocol.length === 0) {
    throw new Error('protocol host: protocol is required')
  }
}

export { MappingStore }
export type { AdapterRegistration, SessionCreateOptions, TurnResult }
export type { MappingStoreOptions }
