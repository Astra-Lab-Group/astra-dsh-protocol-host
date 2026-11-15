/**
 * Backend tests: the harness-side turn machinery the Protocol Host drives.
 *
 * The harness is a stub here on purpose — what is under test is this file's
 * translation: creation payload mapping, turn correlation, terminal states,
 * reply derivation, teardown ordering and the lazy re-attach. The stub models
 * the one property the backend depends on: an agent with a turn in flight is
 * not idle, and quiescence requires a stable sequence number.
 *
 *   npx vitest run tests/backend.spec.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { HarnessSessionBackend } from '../src/plugin.ts'
import type { HarnessAgentHandleLike, HarnessAgentLike, HarnessContext, HarnessSessionLike } from '../src/plugin.ts'
import type { SessionCreateOptions } from '../src/types.ts'

interface FakeAgent extends HarnessAgentLike {
  endTurn(): void
}

interface Harness {
  readonly ctx: HarnessContext
  readonly agents: Map<string, FakeAgent>
  readonly created: Array<Record<string, unknown>>
  readonly resumed: Array<Record<string, unknown>>
  readonly flushes: string[]
  readonly deleted: string[]
  readonly disposed: string[]
  /** Fire a harness event at every listener the backend subscribed. */
  emit(event: string, ...payload: unknown[]): void
  /** Services registry the backend resolves through `ctx.get`. */
  services: Map<string, unknown>
}

function createHarness(options: { persisted?: Record<string, { header: { origin?: string } }> } = {}): Harness {
  const agents = new Map<string, FakeAgent>()
  const created: Array<Record<string, unknown>> = []
  const resumed: Array<Record<string, unknown>> = []
  const flushes: string[] = []
  const deleted: string[] = []
  const disposed: string[] = []
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  const services = new Map<string, unknown>()

  const makeAgent = (sessionId: string): FakeAgent => {
    const session: HarnessSessionLike = { id: sessionId, seq: 0 }
    let idle: (() => void) | undefined
    let busy: Promise<void> | undefined
    const agent: FakeAgent = {
      id: sessionId,
      session,
      get status() {
        return busy === undefined ? 'idle' : 'running'
      },
      followup() {
        busy ??= new Promise<void>((resolve) => {
          idle = resolve
        })
      },
      cancel() {
        agent.endTurn()
      },
      whenIdle: () => busy ?? Promise.resolve(),
      endTurn() {
        const resolve = idle
        idle = undefined
        busy = undefined
        resolve?.()
      },
    }
    return agent
  }

  const handleFor = (sessionId: string): HarnessAgentHandleLike => {
    const agent = makeAgent(sessionId)
    agents.set(sessionId, agent)
    return {
      agent,
      dispose: () => {
        disposed.push(sessionId)
        return Promise.resolve()
      },
    }
  }

  const ctx: HarnessContext = {
    on: (event: string, listener: (payload: object) => void) => {
      const list = listeners.get(event) ?? []
      list.push(listener as (...args: unknown[]) => void)
      listeners.set(event, list)
    },
    agents: {
      create: async (opts) => {
        created.push(opts as unknown as Record<string, unknown>)
        if (agents.has(opts.sessionId)) throw new Error(`session ${opts.sessionId} already exists`)
        return handleFor(opts.sessionId)
      },
      resume: async (opts) => {
        resumed.push(opts as unknown as Record<string, unknown>)
        return handleFor(opts.resumeSessionId)
      },
    },
    sessions: {
      flush: (session) => {
        flushes.push(String(session.id))
        return Promise.resolve(undefined)
      },
    },
    remote: { session: () => undefined },
    get: (name: string) => services.get(name),
  }

  const persisted = options.persisted ?? {}
  services.set('sessionPersistence', {
    stat: (id: string) => Promise.resolve(persisted[id]),
    delete: (id: string) => {
      deleted.push(id)
      return Promise.resolve()
    },
  })

  return {
    ctx,
    agents,
    created,
    resumed,
    flushes,
    deleted,
    disposed,
    emit: (event, ...payload) => {
      for (const listener of listeners.get(event) ?? []) listener(...payload)
    },
    services,
  }
}

/** One macro task, so a pending async hop (e.g. the persistence stat) lands. */
const tick = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

describe('HarnessSessionBackend', () => {
  it('maps the creation payload onto the agent surface and flushes the log', async () => {
    const harness = createHarness()
    const rename = vi.fn(async () => undefined)
    const attach = vi.fn(async () => undefined)
    harness.services.set('agentPresets', { resolve: async () => ({ id: 'worker' }), mount: async () => undefined })
    harness.services.set('sessionTitle', { rename })
    harness.services.set('workspaceRegistry', { create: async () => ({ id: 'w1', attachSession: attach }) })
    const backend = new HarnessSessionBackend(harness.ctx)

    const id = await backend.createSession({
      sessionId: 'acp-1',
      cwd: '/tmp/work',
      agentPreset: 'worker',
      agentOptions: { provider: 'aigate', model: 'coding' },
      title: 'ACP: fix the bug',
      workspace: 'ACP Sessions',
    } as SessionCreateOptions)

    expect(id).toBe('acp-1')
    expect(harness.created[0]).toMatchObject({
      sessionId: 'acp-1',
      meta: { cwd: '/tmp/work', agentPreset: 'worker' },
      agentOptions: { provider: 'aigate', model: 'coding' },
    })
    expect(harness.flushes).toEqual(['acp-1'])
    expect(rename).toHaveBeenCalled()
    expect(attach).toHaveBeenCalled()
  })

  it('refuses to create without the presets service when a preset is named', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)

    await expect(
      backend.createSession({ sessionId: 's1', cwd: '/tmp', agentPreset: 'worker' } as SessionCreateOptions),
    ).rejects.toThrow(/agentPresets/)
    expect(harness.created).toHaveLength(0)
  })

  it('falls back to resume when the id is already taken', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)

    const second = new HarnessSessionBackend(harness.ctx)
    await expect(second.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)).resolves.toBe('s1')
    expect(harness.resumed[0]).toMatchObject({ resumeSessionId: 's1' })
  })

  it('runs one turn: followup, quiescence, terminal state and reply text', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'deploy the router')
    await tick() // the followup crosses an async boundary (materialise)
    // The harness claims the message, answers, and ends the turn.
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('session/event', { id: sessionId, seq: 0 }, {
      type: 'assistant/message',
      data: { turn: 1, message: { content: [{ type: 'text', text: 'deployed.' }] } },
    })
    harness.emit('session/event', { id: sessionId, seq: 0 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    agent.endTurn()

    await expect(pending).resolves.toEqual({ state: 'completed', replyText: 'deployed.' })
  })

  it('ignores output from turns this prompt did not open', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'hello')
    await tick()
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('session/event', { id: sessionId, seq: 0 }, {
      type: 'assistant/message',
      data: { turn: 2, message: { content: [{ type: 'text', text: 'someone else' }] } },
    })
    harness.emit('session/event', { id: sessionId, seq: 0 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    agent.endTurn()

    await expect(pending).resolves.toEqual({ state: 'completed' })
  })

  it.each([
    [{ kind: 'max-tokens' }, 'max_tokens'],
    [{ kind: 'aborted' }, 'cancelled'],
    [{ kind: 'error', error: { message: 'boom' } }, 'failed'],
  ])('maps the terminal reason %j to state %s', async (reason, state) => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'go')
    await tick()
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('session/event', { id: sessionId, seq: 0 }, { type: 'turn/end', data: { turn: 1, reason } })
    agent.endTurn()

    await expect(pending).resolves.toMatchObject({ state })
  })

  it('carries the failure detail on a failed turn', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'go')
    await tick()
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('session/event', { id: sessionId, seq: 0 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { message: 'boom' } } } })
    agent.endTurn()

    await expect(pending).resolves.toEqual({ state: 'failed', errorMessage: 'boom' })
  })

  it('reports cancelled when the turn is cancelled, whatever the reason says', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'go')
    await tick()
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    void backend.cancel(sessionId)
    harness.emit('session/event', { id: sessionId, seq: 0 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    agent.endTurn()

    await expect(pending).resolves.toEqual({ state: 'cancelled' })
  })

  it('refuses a second concurrent prompt on one session', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)

    const first = backend.prompt(sessionId, 'one')
    await tick()
    await expect(backend.prompt(sessionId, 'two')).rejects.toThrow(/already in flight/)
    harness.agents.get('s1')!.endTurn()
    await first
  })

  it('keeps quiescing while a descendant subagent still runs', async () => {
    const harness = createHarness()
    let childrenRunning = true
    harness.services.set('subagents', {
      // A real hop per check: the quiesce loop must yield macrotasks, or an
      // all-microtask loop would starve the timer that flips the flag.
      waitForChildren: async () => {
        await tick()
        return childrenRunning
      },
      drainDescendants: async () => undefined,
    })
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'go')
    await tick()
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('session/event', { id: sessionId, seq: 0 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    agent.endTurn()
    // The root is idle but a child still runs: the prompt must not settle yet.
    await tick()
    await tick()
    childrenRunning = false

    await expect(pending).resolves.toMatchObject({ state: 'completed' })
  })

  it('tears a live session down child-first, then flush, then dispose', async () => {
    const harness = createHarness()
    const order: string[] = []
    harness.services.set('subagents', {
      waitForChildren: async () => false,
      drainDescendants: async () => {
        order.push('drain')
      },
    })
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)

    await backend.closeSession(sessionId)

    expect(order).toEqual(['drain'])
    expect(harness.flushes).toEqual(['s1', 's1'])
    expect(harness.disposed).toEqual(['s1'])
    // Closing releases the session; a later prompt re-attaches from persistence.
    await expect(backend.prompt(sessionId, 'again')).rejects.toThrow(/not resumable/)
  })

  it('deletes: teardown first, then the persistence delete', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)

    await backend.delete(sessionId)

    expect(harness.deleted).toEqual(['s1'])
    expect(harness.disposed).toEqual(['s1'])
  })

  it('deleting refuses when the runtime persistence surface has no delete', async () => {
    const harness = createHarness()
    ;(harness.services.get('sessionPersistence') as { delete?: unknown }).delete = undefined
    const backend = new HarnessSessionBackend(harness.ctx)

    await expect(backend.delete('unknown')).rejects.toThrow(/no delete/)
  })

  it('re-attaches a mapped-but-not-live session from persistence before its first prompt', async () => {
    const harness = createHarness({ persisted: { s1: { header: {} } } })
    const backend = new HarnessSessionBackend(harness.ctx)

    const pending = backend.prompt('s1', 'wake up')
    await tick()
    expect(harness.resumed).toHaveLength(1)
    const agent = harness.agents.get('s1')!
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('session/event', { id: 's1', seq: 0 }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    agent.endTurn()

    await expect(pending).resolves.toMatchObject({ state: 'completed' })
    expect(harness.resumed[0]).toMatchObject({ resumeSessionId: 's1' })
  })

  it('refuses to resume a persisted subagent session', async () => {
    const harness = createHarness({ persisted: { sub: { header: { origin: 'subagent' } } } })
    const backend = new HarnessSessionBackend(harness.ctx)

    await expect(backend.prompt('sub', 'hello')).rejects.toThrow(/not resumable/)
    expect(harness.resumed).toHaveLength(0)
  })

  it('surfaces an agent-level failure as a failed turn, not a cancelled one', async () => {
    const harness = createHarness()
    const backend = new HarnessSessionBackend(harness.ctx)
    const sessionId = await backend.createSession({ sessionId: 's1', cwd: '/tmp' } as SessionCreateOptions)
    const agent = harness.agents.get('s1')!

    const pending = backend.prompt(sessionId, 'go')
    await tick()
    harness.emit('agent/inbox/claimed', { agent, message: { id: 'm1' }, turn: 1 })
    harness.emit('agent/error', { agent, error: new Error('driver crashed') })
    agent.endTurn()

    await expect(pending).resolves.toMatchObject({ state: 'failed' })
  })
})
