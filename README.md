# astra-dsh-protocol-host

Astra Harness Protocol Host: one durable `(protocol, externalId) → sessionId`
mapping and a six-operation control plane behind thin protocol adapters
(ACP, A2A with ANP). Design and boundaries:
`astra-harness/docs/design/protocol-host.md`.

Non-goals (v1): agent directories, capability tables, trust levels, delivery
queues, media, approval UI. Adapters never import harness internals, never keep
a second session mapping, and never cache agent directories.

## Layout

- `src/types.ts` — adapter and backend contracts
- `src/mapping-store.ts` — durable JSON mapping, atomic replace-on-write
- `src/host.ts` — the host service and its validation rules
- `src/plugin.ts` — cordis plugin entry; binds the session backend once, in its
  own context

## Verify

```sh
pnpm install
pnpm test
pnpm build
```

## Hard rules

1. No imports from harness internal packages.
2. One mapping, owned here; adapters must not duplicate it.
3. `selectModel` requires `provider`, `model` and `reasoningEffort` together.
4. Wire protocols never change here; they change in the adapters.
