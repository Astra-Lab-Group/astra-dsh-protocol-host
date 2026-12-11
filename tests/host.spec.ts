import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MappingStore, ProtocolHost, UnknownSessionError } from '../src/host.ts'
import type { ProtocolAdapter, SessionBackend } from '../src/types.ts'

function backendStub() {
  const created: string[] = []
  const createOptions: Array<Record<string, unknown> | undefined> = []
  const prompts: Array<{ sessionId: string; message: string }> = []
  const models: Array<{ sessionId: string } & Record<string, string>> = []
  const closed: string[] = []
  const cancelled: string[] = []
  const deleted: string[] = []
  const rewinds: Array<{ sessionId: string; fromSeq: number }> = []
  let next = 0
  const backend: SessionBackend = {
    createSession: async (options) => {
      const id = `s${++next}`
      created.push(id)
      createOptions.push(options)
      return id
    },
    listSessions: async () => created.map(sessionId => ({ sessionId, title: `title ${sessionId}` })),
    closeSession: async sessionId => void closed.push(sessionId),
    prompt: async (sessionId, message) => {
      prompts.push({ sessionId, message })
      return { state: 'completed', replyText: `reply to ${message}` }
    },
    cancel: async sessionId => void cancelled.push(sessionId),
    delete: async sessionId => void deleted.push(sessionId),
    rewind: async (sessionId: string, fromSeq: number) => {
      rewinds.push({ sessionId, fromSeq })
      return `rewound-${sessionId}`
    },
    selectModel: async (sessionId, model) => void models.push({ sessionId, ...model }),
  }
  return { backend, created, createOptions, prompts, models, closed, cancelled, deleted, rewinds }
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'protohost-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function storeFile(name = 'mapping.json') {
  return join(dir, name)
}

describe('MappingStore', () => {
  it('persists records across reloads', async () => {
    const file = storeFile()
    const first = await MappingStore.load({ file })
    await first.put({
      protocol: 'acp', externalId: 'conv-1', sessionId: 's1',
      createdAt: '2026-11-14T00:00:00Z', lastActiveAt: '2026-11-14T00:00:00Z',
    })
    const second = await MappingStore.load({ file })
    expect(second.get('acp', 'conv-1')?.sessionId).toBe('s1')
    expect(await readFile(file, 'utf8')).toContain('conv-1')
  })

  it('starts empty when the file is missing', async () => {
    const store = await MappingStore.load({ file: storeFile('absent.json') })
    expect(store.list()).toEqual([])
  })

  it('lists per protocol and deletes', async () => {
    const store = await MappingStore.load({ file: storeFile() })
    await store.put({ protocol: 'acp', externalId: 'a', sessionId: 's1', createdAt: 'x', lastActiveAt: 'x' })
    await store.put({ protocol: 'a2a', externalId: 'b', sessionId: 's2', createdAt: 'x', lastActiveAt: 'x' })
    expect(store.list('acp').map(r => r.externalId)).toEqual(['a'])
    expect(await store.delete('a2a', 'b')).toBe(true)
    expect(await store.delete('a2a', 'b')).toBe(false)
  })
})

describe('ProtocolHost', () => {
  it('creates one mapped session per external key and reuses it', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    const first = await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    const second = await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    expect(first).toBe('s1')
    expect(second).toBe('s1')
    expect(stub.created).toEqual(['s1'])
  })

  it('routes prompt, selectModel and cancel through the mapping', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    await host.ensureSession({ protocol: 'a2a', externalId: 'task-9' })
    const result = await host.prompt({ protocol: 'a2a', externalId: 'task-9' }, { message: 'hello' })
    await host.selectModel({ protocol: 'a2a', externalId: 'task-9' }, { provider: 'deepseek', model: 'v4', reasoningEffort: 'high' })
    await host.cancel({ protocol: 'a2a', externalId: 'task-9' })
    expect(stub.prompts).toEqual([{ sessionId: 's1', message: 'hello' }])
    expect(result).toEqual({ state: 'completed', replyText: 'reply to hello' })
    expect(stub.models).toEqual([{ sessionId: 's1', provider: 'deepseek', model: 'v4', reasoningEffort: 'high' }])
    expect(stub.cancelled).toEqual(['s1'])
  })

  it('resolves the session factory once, on creation only', async () => {
    const stub = backendStub()
    let calls = 0
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    host.registerAdapter(
      { id: 'acp', apply: () => {} },
      { sessionFactory: () => { calls += 1; return { preset: 'worker', cwd: '/tmp' } } },
    )
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    await host.ensureSession({ protocol: 'acp', externalId: 'c2' })
    expect(calls).toBe(2)
    expect(stub.createOptions[0]).toEqual({ preset: 'worker', cwd: '/tmp' })
    expect(stub.createOptions[1]).toEqual({ preset: 'worker', cwd: '/tmp' })
  })

  it('forwards the first prompt to the session factory, and only on creation', async () => {
    const stub = backendStub()
    const seen: Array<string | undefined> = []
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    host.registerAdapter(
      { id: 'a2a', apply: () => {} },
      { sessionFactory: (prompt) => { seen.push(prompt); return { title: `A2A: ${prompt ?? ''}` } } },
    )
    await host.ensureSession({ protocol: 'a2a', externalId: 'c1' }, 'deploy the router')
    await host.ensureSession({ protocol: 'a2a', externalId: 'c1' }, 'a second message')
    expect(seen).toEqual(['deploy the router'])
    expect(stub.createOptions[0]).toEqual({ title: 'A2A: deploy the router' })
  })

  it('lets a per-call payload override the registered factory for that creation only', async () => {
    const stub = backendStub()
    let calls = 0
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    host.registerAdapter(
      { id: 'acp', apply: () => {} },
      { sessionFactory: () => { calls += 1; return { cwd: '/registered' } } },
    )
    // ACP's session/new carries a cwd the adapter could not know at registration.
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' }, undefined, { cwd: '/from-the-wire' })
    expect(calls).toBe(0)
    expect(stub.createOptions[0]).toEqual({ cwd: '/from-the-wire' })
    // Without an override the next creation falls back to the factory.
    await host.ensureSession({ protocol: 'acp', externalId: 'c2' })
    expect(calls).toBe(1)
    expect(stub.createOptions[1]).toEqual({ cwd: '/registered' })
    // The override describes creation only: an existing mapping wins.
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' }, undefined, { cwd: '/ignored' })
    expect(stub.created).toEqual(['s1', 's2'])
  })

  it('deleteSession removes persistence artifacts and the mapping, idempotent', async () => {
    const stub = backendStub()
    const file = storeFile()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file }))
    await host.ensureSession({ protocol: 'a2a', externalId: 'c1' })
    await host.deleteSession({ protocol: 'a2a', externalId: 'c1' })
    expect(stub.deleted).toEqual(['s1'])
    expect(await MappingStore.load({ file }).then(m => m.get('a2a', 'c1'))).toBeUndefined()
    // Unknown keys resolve without effect.
    await host.deleteSession({ protocol: 'a2a', externalId: 'gone' })
    expect(stub.deleted).toEqual(['s1'])
    // A later message on the same external id starts a fresh session.
    await host.ensureSession({ protocol: 'a2a', externalId: 'c1' })
    expect(stub.created).toEqual(['s1', 's2'])
  })

  it('works without a session factory', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    host.registerAdapter({ id: 'acp', apply: () => {} })
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    expect(stub.created).toEqual(['s1'])
    expect(stub.createOptions[0]).toBeUndefined()
  })

  it('rejects prompt and selectModel on unknown mappings, but cancel is a no-op', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    await expect(host.prompt({ protocol: 'acp', externalId: 'x' }, { message: 'hi' })).rejects.toBeInstanceOf(UnknownSessionError)
    await expect(host.selectModel(
      { protocol: 'acp', externalId: 'x' },
      { provider: 'p', model: 'm', reasoningEffort: 'r' },
    )).rejects.toBeInstanceOf(UnknownSessionError)
    await expect(host.cancel({ protocol: 'acp', externalId: 'x' })).resolves.toBeUndefined()
    expect(stub.prompts).toEqual([])
  })

  it('enforces the three-field model selection', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    await host.ensureSession({ protocol: 'acp', externalId: 'c' })
    const partial = { provider: 'deepseek', model: 'v4' } as unknown as Parameters<typeof host.selectModel>[1]
    await expect(host.selectModel({ protocol: 'acp', externalId: 'c' }, partial)).rejects.toThrow('reasoningEffort')
    expect(stub.models).toEqual([])
  })

  it('closes the session and drops the mapping; close of unknown key is a no-op', async () => {
    const stub = backendStub()
    const file = storeFile()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file }))
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    await host.closeSession({ protocol: 'acp', externalId: 'c1' })
    expect(stub.closed).toEqual(['s1'])
    const reloaded = await MappingStore.load({ file })
    expect(reloaded.get('acp', 'c1')).toBeUndefined()
    await expect(host.closeSession({ protocol: 'acp', externalId: 'gone' })).resolves.toBeUndefined()
  })

  it('lists sessions per protocol, or all with the explicit opt-in', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    await host.ensureSession({ protocol: 'acp', externalId: 'a' })
    await host.ensureSession({ protocol: 'a2a', externalId: 'b' })
    expect((await host.listSessions({ protocol: 'acp' })).map(r => r.externalId)).toEqual(['a'])
    expect((await host.listSessions({ protocol: 'acp', all: true })).map(r => r.externalId)).toEqual(['a', 'b'])
    const first = (await host.listSessions({ protocol: 'acp' }))[0]
    expect(first?.title).toBe('title s1')
  })

  it('registers adapters once and hands them the contract', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    const seen: unknown[] = []
    const adapter: ProtocolAdapter = {
      id: 'acp',
      apply: (contract) => {
        seen.push(contract)
        void contract.ensureSession({ protocol: 'acp', externalId: 'boot' })
      },
    }
    host.registerAdapter(adapter)
    expect(seen).toHaveLength(1)
    expect(() => host.registerAdapter(adapter)).toThrow('registered twice')
    await vi.waitFor(() => expect(stub.created).toEqual(['s1']), { timeout: 2000 })
    // The adapter's floating ensureSession must finish flushing before the
    // afterEach removes the store directory.
    await vi.waitFor(async () => {
      const content = await readFile(storeFile(), 'utf8')
      expect(content).toContain('boot')
    }, { timeout: 2000 })
  })

  it('refreshes the activity time on prompt and persists it', async () => {
    const stub = backendStub()
    const file = storeFile()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file }))
    await host.ensureSession({ protocol: 'acp', externalId: 'c1' })
    const before = (await MappingStore.load({ file })).get('acp', 'c1')!.lastActiveAt
    await new Promise(r => setTimeout(r, 5))
    await host.prompt({ protocol: 'acp', externalId: 'c1' }, { message: 'hi' })
    const after = (await MappingStore.load({ file })).get('acp', 'c1')!.lastActiveAt
    expect(after >= before).toBe(true)
    expect(after).not.toBe(before)
    const listed = await host.listSessions({ protocol: 'acp' })
    expect(listed[0]?.lastActiveAt).toBe(after)
  })

  it('validates keys', async () => {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    await expect(host.ensureSession({ protocol: '', externalId: 'x' })).rejects.toThrow('protocol is required')
    await expect(host.ensureSession({ protocol: 'acp', externalId: '' })).rejects.toThrow('externalId is required')
  })
})

describe('rewind', () => {
  async function hostWithStub() {
    const stub = backendStub()
    const host = new ProtocolHost(stub.backend, await MappingStore.load({ file: storeFile() }))
    return { host, stub }
  }

  it('rewinds the mapped session and remaps the key to the branch', async () => {
    const { host, stub } = await hostWithStub()
    const key = { protocol: 'acp', externalId: 'conversation-1' }
    const before = await host.ensureSession(key, 'hello')

    const result = await host.rewind(key, 3)

    expect(result.previousSessionId).toBe(before)
    expect(result.sessionId).toBe(`rewound-${before}`)
    expect(stub.rewinds).toEqual([{ sessionId: before, fromSeq: 3 }])

    const listed = await host.listSessions({ protocol: 'acp' })
    expect(listed.map(record => record.sessionId)).toEqual([result.sessionId])
  })

  it('rejects an unmapped key', async () => {
    const { host } = await hostWithStub()
    await expect(host.rewind({ protocol: 'acp', externalId: 'missing' }, 0)).rejects.toThrow()
  })

  it('rejects a non-integer or negative sequence', async () => {
    const { host } = await hostWithStub()
    const key = { protocol: 'acp', externalId: 'conversation-2' }
    await host.ensureSession(key, 'hello')
    await expect(host.rewind(key, -1)).rejects.toThrow(/non-negative integer/)
    await expect(host.rewind(key, 1.5)).rejects.toThrow(/non-negative integer/)
  })
})
