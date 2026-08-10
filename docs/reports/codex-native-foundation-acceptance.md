# Codex-native foundation acceptance

- Date: 2026-08-06
- Product branch: `codex/initial-foundation`
- Fixed upstream baseline: `7a0e974e08c798d1e8d59d407aeb6e24db1313af`
- Codex core changes: none (`codex-rs/` was not modified)

## Delivered gates

| Gate | Result | Evidence |
| --- | --- | --- |
| 0 — boundary | Passed | ADR-001, architecture boundary, and an empty documented patch area establish Codex as the only Agent runtime. |
| 1 — safe events | Passed | Browser-visible events are a strict discriminated contract: started, delta, approval, and terminal only. |
| 2 — local Gateway | Passed | Loopback HTTP/SSE Gateway starts `codex app-server` over stdio, performs the required JSON-RPC lifecycle, and keeps Codex thread IDs internal. |
| 3 — browser workbench | Passed | React/Vite renderer talks only to the Gateway over HTTP/SSE; Playwright exercises Skill selection, approval display, approval submission, and completion. |
| 4 — fixture Skill | Passed | `research-demo` is discovered through Codex, projected through a fixed allowlist, and invoked as explicit `turn/start` Skill input. |
| 5 — acceptance | Passed | This report, the sanitized smoke transcript, test matrix, and real-browser screenshot complete the foundation evidence. |

## Runtime and provider policy

The runtime identity is the fixed upstream SHA above, not a floating branch.
The deterministic smoke build reported `codex-app-server 0.0.0` because it was
built from that pinned source. Normal Gateway startup uses the user's local
`codex app-server`; the direct executable override is a local reproducibility
aid, not a renderer feature.

Provider selection, authentication, model configuration, and Codex's internal
thread identity remain inside the local Codex process and user configuration.
The browser only reaches the loopback Gateway and receives product run IDs plus
the safe event contract. It receives neither provider data nor process,
filesystem, command, credential, raw tool, or private-prompt data.

## Verification

The final regression run passed all of the following:

| Check | Result |
| --- | --- |
| `pnpm --filter @ews/contracts test` | 6 passed |
| `pnpm --filter @ews/gateway test` | 5 passed |
| Gateway type check | passed |
| `pnpm --filter @ews/web test` | 3 passed |
| Web type check and Vite production build | passed |
| Playwright browser flow | 1 passed |
| Real pinned-Codex Gateway smoke | started, streamed Skill output, completed |
| Real browser smoke | completed with `research-demo` selected |

The browser test uses a deterministic mock Gateway for the approval round trip;
the Gateway test uses a fake app-server transport to assert the exact approval
response and redaction boundary. The real smoke uses the pinned Codex
app-server and proves discovery plus the Skill's observable output effect.

## Real-browser evidence

The captured browser run selected `research-demo`, completed through the local
Gateway, and visibly produced the required research brief structure.

![Completed browser workbench run](evidence/codex-native-foundation-browser.png)

## Sanitized real-Codex transcript

The following is a deliberately minimized representation of the real SSE run;
the product run identifier and timestamps are omitted.

```text
run.started
assistant.delta: "…research-demo… **Question:** … **Evidence:** …
                  **Uncertainty:** … **Next action:** …"
run.completed: completed
```

The matching browser run showed the same four sections. No Codex thread ID,
absolute path, command payload, credential, provider response, or private
prompt appears in the transcript, screenshot, or public event JSON.

## No-secrets proof

- The contract tests reject events containing internal IDs, paths, command
  content, credential-shaped text, and serialized runtime payloads.
- Gateway tests assert that raw app-server command and workspace data cannot
  reach the approval card; the browser test asserts that an internal thread
  marker is absent from the rendered page.
- The renderer uses only `/api/skills`, `/api/runs`, and product-run SSE URLs.
  Its Skill parser accepts exactly `name`, `description`, and `enabled`.
- The public fixture contains no credential or private configuration, and the
  browser sends only its allowlisted name. The fixed `SKILL.md` path is chosen
  inside the Gateway.
- Source checks for common key and bearer-token patterns in production
  `product/*/src` code and the acceptance documents returned no matches. The
  only wider `product/` hit is the intentionally fake bearer string in the
  redaction test that proves such text is rejected.

## Known limits and next stage

- Product runs are in memory. Case, Session, Artifact, tenant, identity,
  authorization, billing, and audit persistence are intentionally not built.
- Approval presentation is verified end-to-end with the deterministic browser
  fixture and at the Gateway boundary with a fake app-server. In this local
  real-smoke environment, the model did not emit an app-server-native approval
  request; production rollout needs a dedicated real approval scenario.
- Safe event projection is an intentional narrow allowlist. Future structured
  agent outputs require an explicit public schema and new redaction tests.
- The current browser workbench is a local foundation, not an Electron host or
  a remote multi-user service.

Recommended continuation order:

1. **Workbench Core** — add durable Case/Session/Artifact authority and
   authorization around the proven Gateway boundary.
2. **TCKB migration candidate** — convert validated research contracts and
   public fixtures into versioned server-side Codex Skills.
3. **TotalCommand UI migration candidate** — migrate workflow interaction
   patterns onto the safe browser event model.
4. **Electron host integration** — add desktop lifecycle and local privilege
   handling only after the previous product authority is in place.
