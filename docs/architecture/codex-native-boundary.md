# EWS-runtime Codex-native foundation boundary

## Purpose

This document defines the security and ownership boundary for the first
browser-debuggable EWS-runtime vertical slice. It is normative for
product code added under `product/`.

EWS-runtime is the EWS-owned Agent runtime built from open-source Codex. It is
not the installed Codex App and is not connected to `doki-plane`.

## Fixed runtime baseline

| Item | Value |
| --- | --- |
| Upstream repository | `https://github.com/openai/codex.git` |
| Pinned commit | `7a0e974e08c798d1e8d59d407aeb6e24db1313af` |
| Pinned commit timestamp | `2026-08-06T03:48:54Z` |
| Product branch | `codex/initial-foundation` |
| Fork remote | `origin` (`https://github.com/vicjincn/codex.git`) |
| Upstream remote | `upstream` (`https://github.com/openai/codex.git`) |

The SHA, rather than `upstream/main`, is the production runtime identity. An
upgrade is a reviewed pin change governed by ADR-001.

## Runtime and product ownership

| Layer | Owns | Does not own |
| --- | --- | --- |
| Codex kernel | Threads and turns, Skills discovery/loading, tools, approvals, sandbox, workspace, local execution, raw agent stream | Cases, users, billing, production knowledge, artifacts, product UI |
| Product Gateway | Loopback HTTP/SSE boundary, stdio app-server lifecycle, product run IDs, safe event projection, Skill allowlisting | Browser rendering, authority for Codex internals, public network access |
| Browser renderer | Request input, safe event display, approval interaction, explicit Skill selection | Node, shell, filesystem, secrets, Codex token, app-server connection, raw Codex events |
| Future product domain | Case/Session/Artifact identity, tenancy, authorization, audit, knowledge, reports, downloads, billing | Codex execution internals |

## Required execution path

```mermaid
flowchart LR
  B["Browser renderer"] -->|"HTTP / SSE: safe product API"| G["Product Gateway\n127.0.0.1 only"]
  G -->|"JSONL JSON-RPC over stdio"| C["codex app-server"]
  C --> K["Codex kernel\nthreads, turns, tools, Skills"]
  K --> C
  C -->|"raw internal events"| G
  G -->|"validated, redacted events"| B
```

The renderer never opens a direct connection to `codex app-server`. The gateway
starts and supervises app-server through stdio, not through a public
WebSocket. The gateway binds only to `127.0.0.1`; future remote access requires
a new reviewed architecture decision.

## Event and data boundary

The public run contract may expose only these event kinds in the foundation:

- `run.started`
- `assistant.delta`
- `approval.requested`
- `run.completed`

Before any event reaches SSE, the gateway rejects or removes data containing:

- absolute filesystem paths or working directories;
- raw commands or tool arguments;
- provider response payloads;
- API keys, tokens, or other credentials;
- Codex internal thread IDs; and
- private prompts or other non-product-safe execution context.

The gateway retains the internal `product runId → codexThreadId` mapping. It
does not return the Codex thread ID to the renderer or use it as a durable
product identifier.

## Skill boundary

Only public fixture Skills are permitted in this foundation. The gateway gets
the available Skills from Codex, returns safe metadata only (such as name,
description, and enabled state), and chooses the fixed Skill path itself.
Browser requests may name an allowlisted Skill but may not supply a path,
`SKILL.md` content, or arbitrary skill identifier. Commercial Skills,
production knowledge bases, and private rubrics are never packaged into the
browser or a future Electron renderer.

## Repository and patch boundary

- New product code belongs exclusively under `product/`.
- `codex-rs/` is unchanged by the foundation unless a demonstrated generic
  Codex defect requires a separate patch.
- Every exception has a self-contained record in `patches/ews/` with the
  motivation, affected upstream SHA, upstream tracking reference, and
  regression command/result.
- Whitebox, TCKB, TotalCommand, SkillFoundry, and Knowledge Factory remain
  read-only sources of contracts, test goals, and migration semantics. Their
  runtime source is not copied into this repository or the execution path.

## Deliberate non-goals for this phase

The foundation does not implement Electron, accounts, billing, tenancy,
authorization, persistent Case/Session records, production knowledge retrieval,
artifact/report lifecycle, or a complete professional-consulting UI. Its only
target vertical slice is a safe browser request to a local Codex-backed run,
including one approval and an explicit public fixture Skill.

## Boundary verification required by later gates

1. Contract tests reject prohibited event fields.
2. Gateway tests prove stdio launch and the required JSON-RPC lifecycle.
3. Browser tests prove HTTP/SSE-only integration and approval presentation.
4. Real local Codex smoke tests prove an actual streamed run and an explicit
   Skill effect.
5. The acceptance report includes a sanitized event transcript and evidence
   that the renderer received no secret, path, command, private prompt, or
   Codex thread ID.
