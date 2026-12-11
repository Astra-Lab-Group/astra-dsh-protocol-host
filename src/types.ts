/**
 * Contracts for the Protocol Host and its thin adapters.
 *
 * The host owns exactly one thing: the durable mapping from
 * `(protocol, externalId)` to an internal session id, plus the control-plane
 * operations every external protocol needs. It knows nothing about wire
 * formats, discovery, or agent registries — those live in the adapters and in
 * the constellation service respectively (see docs/design/protocol-host.md).
 */

/** Identifies one external conversation on one protocol. */
export interface ExternalSessionKey {
  /** Adapter id, e.g. `acp`, `a2a`. Stable across restarts. */
  readonly protocol: string
  /** The protocol's own conversation/task identifier. */
  readonly externalId: string
}

/**
 * Harness-specific payload used when the backend creates a fresh session
 * (preset, cwd, title, model — the adapter decides; the Host never interprets
 * it).
 */
export interface SessionCreateOptions {
  readonly [key: string]: unknown
}

/** The terminal outcome of one turn, returned by `prompt`. */
export interface TurnResult {
  readonly state: string
  readonly replyText?: string | undefined
  /** Human-readable failure detail, present when the state is failed. */
  readonly errorMessage?: string | undefined
  readonly artifacts?: readonly unknown[] | undefined
}

/** The runtime operations the host drives on the harness session layer. */
export interface SessionBackend {
  createSession(options?: SessionCreateOptions): Promise<string>
  listSessions(): Promise<Array<{ sessionId: string; title?: string | undefined; updatedAt?: number | undefined }>>
  closeSession(sessionId: string): Promise<void>
  /** Send one user prompt and resolve when the turn reaches a terminal state. */
  prompt(sessionId: string, message: string): Promise<TurnResult>
  cancel(sessionId: string): Promise<void>
  /** Remove one stored session's persistence artifacts. Idempotent on unknown ids. */
  delete(sessionId: string): Promise<void>
  /** Rewind one session to an inclusive event seq; returns the NEW session id. */
  rewind(sessionId: string, fromSeq: number): Promise<string>
  /** All three fields are required — omitting reasoningEffort silently falls back. */
  selectModel(sessionId: string, model: { provider: string; model: string; reasoningEffort: string }): Promise<void>
}

/** Model selection payload; every field is mandatory (see the design doc). */
export interface ModelSelection {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort: string
}

/** A prompt issued from an external protocol. */
export interface PromptRequest {
  readonly message: string
}

/** Per-adapter registration options. */
export interface AdapterRegistration {
  /**
   * Produces the harness-specific creation payload for a brand-new session.
   * Called at most once per creating `ensureSession`; adapters that need
   * preset mounts, workspaces or titles supply this. The first prompt is
   * forwarded because a payload may depend on it (a session title summarised
   * from the opening message is the common case).
   */
  readonly sessionFactory?: (firstPrompt?: string) => SessionCreateOptions | Promise<SessionCreateOptions>
}

/** One durable mapping record. */
/**
 * One mapped session, plus the harness's display fields when that session still
 * exists. A record whose session is gone keeps the mapping and carries neither.
 */
export type ListedSession = MappingRecord & {
  readonly title?: string | undefined
  readonly updatedAt?: number | undefined
}

export interface MappingRecord {
  readonly protocol: string
  readonly externalId: string
  readonly sessionId: string
  /** ISO-8601 creation time. */
  readonly createdAt: string
  /** ISO-8601 last activity time; refreshed by prompt, cancel and selectModel. */
  readonly lastActiveAt: string
}

/** What an adapter sees. Adapters never touch the session layer directly. */
export interface ProtocolHostContract {
  /**
   * Return the mapped session id, creating and recording one when absent.
   *
   * `firstPrompt` reaches the adapter's session factory so a creation payload
   * can depend on the opening message. `createOptions` overrides the factory
   * for this one creation: a wire protocol may carry per-session payload it
   * cannot know at registration time (ACP's `session/new` carries a `cwd`).
   * Both are ignored when a mapping already exists — they describe creation
   * only, never a resume.
   */
  ensureSession(
    key: ExternalSessionKey,
    firstPrompt?: string,
    createOptions?: SessionCreateOptions,
  ): Promise<string>
  /** List sessions; `all` opts into other protocols' sessions for aggregation UIs. */
  listSessions(options: { protocol: string; all?: boolean }): Promise<readonly ListedSession[]>
  /** Close the session and drop the mapping. Unknown keys are a no-op. */
  closeSession(key: ExternalSessionKey): Promise<void>
  /**
   * Delete the session's persistence artifacts and drop the mapping. Unknown
   * keys are a no-op. The sweeper and plugin storage retention build on this.
   */
  deleteSession(key: ExternalSessionKey): Promise<void>

  /**
   * Rewind the session behind `key` to an inclusive event seq and remap the key to
   * the resulting session, so the next prompt continues on the rewound branch. The
   * source session is left untouched. Returns the new and the replaced session ids.
   */
  rewind(key: ExternalSessionKey, fromSeq: number): Promise<{ sessionId: string; previousSessionId: string }>
  /** Send a prompt through the mapped session. Unknown keys throw. */
  prompt(key: ExternalSessionKey, request: PromptRequest): Promise<TurnResult>
  /** Cancel the in-flight turn. Unknown keys are a no-op. */
  cancel(key: ExternalSessionKey): Promise<void>
  /** Select the model; all three fields are required. */
  selectModel(key: ExternalSessionKey, model: ModelSelection): Promise<void>
}

/**
 * A thin adapter: translates one wire protocol into host calls. It must not
 * import harness internals, keep its own session mapping, or cache agent
 * directories (see `protocol-host.md` §hard rules).
 */
export interface ProtocolAdapter {
  /** Stable adapter id; doubles as the `protocol` field of mapping keys. */
  readonly id: string
  /** Called exactly once by the host at registration. */
  apply(host: ProtocolHostContract): void
}
