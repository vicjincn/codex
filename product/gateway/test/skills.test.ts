import assert from "node:assert/strict";
import test from "node:test";

import { CodexSkillCatalog } from "../src/skill-catalog.js";
import type { CodexTransport } from "../src/run-service.js";

test("lists only allowlisted fixture Skill metadata from Codex", async () => {
  const transport = new SkillsTransport();
  const catalog = new CodexSkillCatalog(transport, {
    cwd: "/workspace",
    fixtureRoot: "/workspace/product/skills",
    allowlist: {
      "research-demo": "/workspace/product/skills/research-demo/SKILL.md",
    },
  });

  const skills = await catalog.list();

  assert.deepEqual(skills, [
    {
      name: "research-demo",
      description:
        "Structure a short research brief when the user explicitly requests a research demo.",
      enabled: true,
    },
  ]);
  assert.deepEqual(
    transport.messages.map(({ method }) => method),
    ["skills/extraRoots/set", "skills/list"],
  );
  assert.doesNotMatch(JSON.stringify(skills), /workspace/);
});

test("rejects an unknown Skill name instead of accepting a browser path", async () => {
  const transport = new SkillsTransport();
  const catalog = new CodexSkillCatalog(transport, {
    cwd: "/workspace",
    fixtureRoot: "/workspace/product/skills",
    allowlist: {
      "research-demo": "/workspace/product/skills/research-demo/SKILL.md",
    },
  });

  await assert.rejects(() => catalog.resolve("/tmp/untrusted/SKILL.md"));
});

class SkillsTransport implements CodexTransport {
  readonly messages: Array<{ method: string; params: unknown }> = [];

  async request(method: string, params: unknown): Promise<unknown> {
    this.messages.push({ method, params });
    if (method === "skills/list") {
      return {
        data: [
          {
            skills: [
              {
                name: "research-demo",
                description:
                  "Structure a short research brief when the user explicitly requests a research demo.",
                enabled: true,
                path: "/workspace/product/skills/research-demo/SKILL.md",
              },
              {
                name: "not-allowlisted",
                description: "Must not reach the browser.",
                enabled: true,
                path: "/workspace/private/SKILL.md",
              },
            ],
          },
        ],
      };
    }
    return {};
  }

  async notify(): Promise<void> {}

  async respond(): Promise<void> {}

  onNotification(): void {}

  onRequest(): void {}
}
