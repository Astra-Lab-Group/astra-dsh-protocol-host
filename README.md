---
description: "Astra Harness Protocol Host: one durable `(protocol, externalId) → sessionId` mapping and a six-operation control plane behind thin protocol adapters (ACP, A2A with ANP). Design and boundaries:..."
kind: "package-reference"
---

# astra-dsh-protocol-host

English | [中文](README.zh.md)

## Summary


Astra Harness Protocol Host: one durable `(protocol, externalId) → sessionId` mapping and a six-operation control plane behind thin protocol adapters (ACP, A2A with ANP). Design and boundaries: `astra-harness/docs/design/protocol-host.md`.

Non-goals (v1): agent directories, capability tables, trust levels, delivery queues, media, approval UI. Adapters never import harness internals, never keep a second session mapping, and never cache agent directories.

## Table of Contents

- Layout
- Verify
- Hard rules

## Layout

- `src/types.ts` — adapter and backend contracts
- `src/mapping-store.ts` — durable JSON mapping, atomic replace-on-write
- `src/host.ts` — the host service and its validation rules
- `src/plugin.ts` — cordis plugin entry; binds the session backend once, in its own context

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

## Dev Note

Build and test with this repository's standard workflow (`npm run build`, `npm test`); see AGENTS.md for the loop.

## Model Experience

Indirectly, through the sessions it creates and routes for protocol adapters.

#### KV Cache effect

A created session starts a fresh prefix; a routed prompt appends to an existing session exactly as a local turn would.

## Known Limitations and Deferred Work

- **The v1 non-goals stand** — agent directories, capability tables, trust levels, delivery queues, media, and approval UI stay out of scope.
- **One mapping, owned here** — an adapter that keeps its own session bookkeeping cannot use this host; the mapping must have a single owner.
