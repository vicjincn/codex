type StartRunRequest = {
  request: string;
};

type StartRunResponse = {
  runId: string;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProductRunId(value: unknown): value is string {
  return typeof value === "string" && /^run_[A-Za-z0-9_-]+$/u.test(value);
}
