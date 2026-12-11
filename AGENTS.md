# AGENTS.md — astra-dsh-protocol-host

## Scope

The Protocol Host: one durable `(protocol, externalId) -> sessionId` mapping and
a six-operation control plane behind thin protocol adapters (ACP, A2A with ANP),
published as `@astra-lab-group/astra-dsh-protocol-host`.

Out of scope, deliberately: agent directories, capability tables, trust levels,
delivery queues, media, and approval UI. Adapters never import harness internals,
never keep a second session mapping, and never cache agent directories. The
boundary is stated in `docs/design/protocol-host.md`.

## Working style

- `npm test` runs the host and backend suites; `npm run build` compiles; `npm run
  typecheck` checks without emitting. All three run in CI before a merge.
- Changes go to `development`. `main` takes pull requests only.
- The bilingual README is one file per language with `README.i18n.yaml` recording
  the pairing. A change to either language updates both.

## Principles

- The version line is this repository's. It does not track a distribution's
  upstream release; a package reporting a version it does not have claims a
  contract it does not hold in full.
- The licence is AGPL-3.0-or-later, in `LICENSE`. Adding a file under another
  licence means saying so in this file.
- Nothing private goes in this repository. It is public: no machine names, no
  addresses, no credential or environment-variable names that identify a host.

## Completion discipline

- The README pair, the AGENTS pair and the licence are verified rather than
  assumed: the licence is read back from the forge, and a metadata change is
  confirmed with a GET rather than trusted from the write.
- Protection is probed, not read back: a throwaway commit must be refused on
  `main` and accepted on `development`.
