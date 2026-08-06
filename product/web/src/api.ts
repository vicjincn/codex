type StartRunRequest = {
  request: string;
  skillName?: string;
};

type StartRunResponse = {
  runId: string;
};

export type BrowserSkill = {
  name: string;
  description: string;
  enabled: boolean;
};

export async function startRun(
  input: StartRunRequest,
): Promise<StartRunResponse> {
  const response = await fetch("/api/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });

  if (!response.ok) {
    throw new Error("The local Gateway could not start this run.");
  }

  const value: unknown = await response.json();
  if (!isRecord(value) || !isProductRunId(value.runId)) {
    throw new Error("The local Gateway returned an invalid run.");
  }
  return { runId: value.runId };
}

export async function approveRun(
  runId: string,
  approvalId: string,
): Promise<void> {
  const response = await fetch(
    `/api/runs/${encodeURIComponent(runId)}/approve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approvalId }),
    },
  );

  if (!response.ok) {
    throw new Error("The local Gateway could not apply that approval.");
  }
}

export async function listSkills(): Promise<BrowserSkill[]> {
  const response = await fetch("/api/skills");
  if (!response.ok) {
    throw new Error("The local Gateway could not load available Skills.");
  }

  const value: unknown = await response.json();
  if (!isRecord(value) || !Array.isArray(value.skills)) {
    throw new Error("The local Gateway returned invalid Skills.");
  }

  return value.skills.map(parseBrowserSkill);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProductRunId(value: unknown): value is string {
  return typeof value === "string" && /^run_[A-Za-z0-9_-]+$/u.test(value);
}

function parseBrowserSkill(value: unknown): BrowserSkill {
  if (
    !isRecord(value) ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    typeof value.enabled !== "boolean" ||
    Object.keys(value).some(
      (key) => key !== "name" && key !== "description" && key !== "enabled",
    )
  ) {
    throw new Error("The local Gateway returned invalid Skills.");
  }
  return {
    name: value.name,
    description: value.description,
    enabled: value.enabled,
  };
}
