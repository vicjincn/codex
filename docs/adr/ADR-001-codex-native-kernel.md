# ADR-001: EWS-runtime on the Codex-native kernel

- Status: Accepted for the foundation phase
- Date: 2026-08-06
- Decision owners: EWS-runtime engineering
- Upstream baseline: `openai/codex` commit `7a0e974e08c798d1e8d59d407aeb6e24db1313af` (`Harden network proxy MITM authorization (#37211)`, 2026-08-06T03:48:54Z)

## Context

EWS-runtime provides the EWS product with a local, inspectable Agent runtime for browser-first
professional workflows. The runtime must own agent threads and turns, Skills
discovery/loading, tool execution, approvals, sandboxing, workspaces, and
streaming agent events. Product concerns must remain independently evolvable
and must not be coupled to an alternate agent runtime during the migration.

Whitebox, TCKB, and TotalCommand contain useful capability descriptions,
contracts, fixtures, and regression evidence. They are not the runtime for
this foundation phase.

## Decision

Codex is the candidate kernel and the only Agent runtime in the initial
production execution chain. Product-specific code is additive and lives only
under `product/`; Codex source under `codex-rs/` remains unmodified unless a
separate, evidenced upstream defect requires a narrowly scoped patch.

EWS-runtime is independent of both the installed Codex App and `doki-plane`.
It must never act as Doki's gateway or receive Doki task-dispatch integration.

The first integration is browser-first. A local Product Gateway will own the
`codex app-server` process over stdio and expose a product-safe HTTP/SSE API
only on loopback. The browser renderer is an untrusted presentation client: it
does not connect to app-server and never receives process, filesystem, shell,
credential, provider, or internal-thread capabilities.

Codex `threadId` is an internal execution correlation identifier. Product
authority will later be represented by Case, Session, Run, and Artifact
objects; none of those product domains are implemented by this decision.

## Consequences

### Included in the kernel boundary

- Agent thread and turn execution.
- Skill discovery and loading.
- Tool calls, approvals, sandboxing, workspaces, and local execution.
- Streamed low-level agent events, which the gateway transforms into a small,
  safe browser-visible event contract.

### Explicitly outside Codex

- Case and Session ownership, users, tenants, roles, and permissions.
- Accounts, billing, audit, commercial controls, and business policy.
- Knowledge retrieval, production knowledge bases, professional rubrics, and
  proprietary Skills.
- Artifact and report lifecycle, versioning, downloads, and product UI.
- Electron packaging and host integration.

### Migration posture

- Whitebox is read-only during migration and may serve only as a capability
  inventory, test oracle, or regression-evidence source. It is not placed in
  the execution chain.
- TCKB and SkillFoundry capabilities become controlled server-side APIs or
  versioned Codex Skills only after their own contracts and regression proof.
- TotalCommand UI concepts may migrate incrementally after the runtime and
  product boundaries are proven; it does not replace Codex as the runtime.

## Version and upgrade policy

The runtime is pinned to the exact Git commit recorded above. `upstream/main`
is a discovery reference, never a floating production dependency. Every
upgrade must be proposed as a dedicated change that records the previous and
candidate SHAs, release notes or relevant upstream commits, compatibility
assessment, and the resulting regression evidence. The change must run the
foundation contract, gateway, web, and real-Codex smoke checks before the pin
is moved. A failed regression keeps the prior pin in place.

The initially forked repository has `origin` set to the product fork and
`upstream` set to `https://github.com/openai/codex.git`. The foundation branch
is `codex/initial-foundation` and starts at the pinned upstream commit.

## Patch policy

Product requirements must not be satisfied by silently changing Codex core.
If a general upstream defect blocks the product, it must be handled as one
independent patch:

1. Document the problem, affected pinned SHA, motivation, and regression test
   in `patches/ews/`.
2. Keep the source change isolated from product changes and commit it
   separately.
3. Prefer an upstream issue or contribution, recording its reference and
   eventual disposition.
4. Retire the local patch when an upgraded upstream pin contains the fix.

No foundation feature is allowed to rely on an undocumented private fork
behavior.

## Rejected alternatives

- Running Whitebox and Codex together in one production Agent chain: this
  leaves two sources of runtime truth and makes approval, tool, and event
  semantics ambiguous.
- Allowing the browser to communicate with app-server: it exposes privileged
  local execution capabilities and makes event redaction unenforceable.
- Treating Codex thread IDs as product object IDs: this couples durable product
  records to a replaceable runtime implementation.

## Review trigger

Revisit this ADR before introducing a second runtime, a non-loopback gateway,
Electron host privileges, product-domain persistence, or any Codex core patch.
