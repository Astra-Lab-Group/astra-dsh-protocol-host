# astra-dsh-protocol-host — design and contract

Status: first version. Scope: the host service's public contract, its session
mapping, and the adapter boundary. The harness-side rationale lives in
`astra-harness/docs/design/protocol-host.md`; this document is the contract the
adapters and the service code implement.

## Purpose

One durable `(protocol, externalId) → sessionId` mapping and one control plane,
behind thin protocol adapters. The adapters translate their wire protocol; the
host owns everything session-shaped, so two adapters never disagree about which
harness session an external chat means.

## The contract (`ProtocolHostContract`)

| Operation | Semantics | Unknown key |
|:--|:--|:--|
| `ensureSession(key, firstPrompt?, createOptions?)` | returns the mapped session id, creating and recording one when absent | creates |
| `listSessions({ protocol, all? })` | mapping records of one protocol (or all protocols for aggregation UIs) | — |
| `prompt(key, request)` | one prompt; resolves at the turn's terminal state | **throws** |
| `cancel(key)` | cancels the in-flight turn | no-op |
| `closeSession(key)` | closes the session and drops the mapping | no-op |
| `deleteSession(key)` | removes the session's persistence artifacts and drops the mapping | no-op |
| `selectModel(key, model)` | selects the model; `provider`, `model`, `reasoningEffort` all required | **throws** |
| `rewind(key, fromSeq)` | rewinds the mapped session to an inclusive event seq and remaps the key to the resulting branch | **throws** on an unknown key or an invalid seq |

`firstPrompt` and `createOptions` describe creation only; both are ignored when
a mapping already exists — they are never a resume. `deleteSession` is what the
session sweeper and plugin storage retention build on.

## The mapping

- Key: `ExternalSessionKey` = `{ protocol, externalId }`; protocol ids are the
  adapter ids.
- Store: one durable JSON file, replaced atomically on write (tmp + rename); the
  path is bound once at startup.
- `MappingRecord` carries the session id, protocol, external id and an ISO-8601
  `updatedAt` refreshed by prompt, cancel and selectModel.

## The adapter boundary

An adapter (`ProtocolAdapter`) translates one wire protocol into the contract's
calls. It must not:

1. import harness internal packages;
2. keep a second session mapping;
3. cache agent directories;
4. change its wire protocol in this repository.

## The backend

`SessionBackend` is the harness-facing side: `createSession`, `prompt`,
`closeSession`, `delete`, `selectModel`. The host validates arguments and the
mapping; the backend owns the harness session lifecycle.

## Failure semantics

- `prompt` / `selectModel` on an unknown key throw: the caller asked to act on a
  session that is not there.
- Lifecycle operations (`cancel`, `close`, `delete`) on unknown keys are no-ops
  (idempotent by contract).
- A malformed or unreadable mapping file fails the mount; an empty mapping and an
  unreadable one must never look the same.

## Non-goals (v1)

Agent directories, capability tables, trust levels, delivery queues, media and
approval UI.
