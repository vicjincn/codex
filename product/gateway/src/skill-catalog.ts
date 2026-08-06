import type { CodexTransport } from "./run-service.js";

export type BrowserSkill = {
  name: string;
  description: string;
  enabled: boolean;
};

export type ResolvedSkill = BrowserSkill & {
  path: string;
};

type SkillCatalogOptions = {
  cwd: string;
  fixtureRoot: string;
  allowlist: Record<string, string>;
};

/** Projects Codex Skill discovery into the product's fixed fixture allowlist. */
export class CodexSkillCatalog {
  private extraRootsRegistered = false;

  constructor(
    private readonly transport: CodexTransport,
    private readonly options: SkillCatalogOptions,
  ) {}

  async list(): Promise<BrowserSkill[]> {
    if (!this.extraRootsRegistered) {
      await this.transport.request("skills/extraRoots/set", {
        extraRoots: [this.options.fixtureRoot],
      });
      this.extraRootsRegistered = true;
    }

    const result = await this.transport.request("skills/list", {
      cwds: [this.options.cwd],
      forceReload: true,
    });
    return this.project(result);
  }

  async resolve(name: string): Promise<ResolvedSkill> {
    const discovered = await this.list();
    const skill = discovered.find((candidate) => candidate.name === name);
    const path = this.options.allowlist[name];
    if (!skill || !path || !skill.enabled) {
      throw new Error("The requested Skill is not available");
    }
    return { ...skill, path };
  }

  private project(value: unknown): BrowserSkill[] {
    if (!isRecord(value) || !Array.isArray(value.data)) {
      throw new Error("Codex returned an invalid Skills list");
    }

    const projected: BrowserSkill[] = [];
    for (const entry of value.data) {
      if (!isRecord(entry) || !Array.isArray(entry.skills)) {
        continue;
      }
      for (const rawSkill of entry.skills) {
        const skill = browserSkillFrom(rawSkill, this.options.allowlist);
        if (
          skill &&
          !projected.some((candidate) => candidate.name === skill.name)
        ) {
          projected.push(skill);
        }
      }
    }
    return projected;
  }
}

function browserSkillFrom(
  value: unknown,
  allowlist: Record<string, string>,
): BrowserSkill | undefined {
  if (!isRecord(value) || typeof value.name !== "string") {
    return undefined;
  }
  const expectedPath = allowlist[value.name];
  if (
    !expectedPath ||
    value.path !== expectedPath ||
    typeof value.description !== "string" ||
    typeof value.enabled !== "boolean"
  ) {
    return undefined;
  }
  return {
    name: value.name,
    description: value.description,
    enabled: value.enabled,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
