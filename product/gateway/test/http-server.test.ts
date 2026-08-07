import assert from "node:assert/strict";
import test from "node:test";

import type { BrowserVisibleRunEvent } from "@ews/contracts";

import { createHttpServer } from "../src/http-server.js";
import type {
  BrowserRunService,
  PublicRun,
  StartRunInput,
} from "../src/run-service.js";
import type { BrowserSkill } from "../src/skill-catalog.js";

test("accepts a bounded browser conversation history without accepting extra fields", async () => {
  const service = new CapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const response = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "继续回答",
        history: [{ role: "assistant", content: "上一轮" }],
      }),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { runId: "run_01J0HTTP" });
    assert.deepEqual(service.input, {
      request: "继续回答",
      history: [{ role: "assistant", content: "上一轮" }],
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

class CapturingService implements BrowserRunService {
  input: StartRunInput | undefined;

  async createRun(input: StartRunInput): Promise<PublicRun> {
    this.input = input;
    return { runId: "run_01J0HTTP" };
  }

  eventsFor(_runId: string): readonly BrowserVisibleRunEvent[] {
    return [];
  }

  async listSkills(): Promise<BrowserSkill[]> {
    return [];
  }

  subscribe(
    _runId: string,
    _listener: (event: BrowserVisibleRunEvent) => void,
  ): () => void {
    return () => undefined;
  }

  async approve(_runId: string, _approvalId: string): Promise<void> {
    return undefined;
  }
}

async function listen(
  server: ReturnType<typeof createHttpServer>,
): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}
