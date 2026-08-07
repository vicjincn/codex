import assert from "node:assert/strict";
import test from "node:test";

import { ChatCompletionsRunService } from "../src/chat-completions-service.js";

test("streams a compatible chat completion without exposing provider credentials", async () => {
  let requestBody: unknown;
  const service = new ChatCompletionsRunService({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    createRunId: () => "run_01J0CHAT",
    now: () => "2026-08-07T03:00:00.000Z",
    fetchFn: async (_url, init) => {
      requestBody = JSON.parse(String(init?.body));
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，世界"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    },
  });

  const { runId } = await service.createRun({
    request: "继续这个对话",
    history: [{ role: "assistant", content: "前一轮回答" }],
  });

  await waitForCompletion(service, runId);

  assert.deepEqual(requestBody, {
    model: "hy3",
    messages: [
      { role: "assistant", content: "前一轮回答" },
      { role: "user", content: "继续这个对话" },
    ],
    stream: true,
  });
  assert.deepEqual(service.eventsFor(runId), [
    {
      type: "run.started",
      runId: "run_01J0CHAT",
      occurredAt: "2026-08-07T03:00:00.000Z",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0CHAT",
      occurredAt: "2026-08-07T03:00:00.000Z",
      delta: "你好",
    },
    {
      type: "assistant.delta",
      runId: "run_01J0CHAT",
      occurredAt: "2026-08-07T03:00:00.000Z",
      delta: "，世界",
    },
    {
      type: "run.completed",
      runId: "run_01J0CHAT",
      occurredAt: "2026-08-07T03:00:00.000Z",
      status: "completed",
    },
  ]);
  assert.doesNotMatch(
    JSON.stringify(service.eventsFor(runId)),
    /provider-secret/,
  );
});

test("rejects a single model-context item above the local hard limit", async () => {
  const service = new ChatCompletionsRunService({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
  });

  await assert.rejects(
    service.createRun({ request: "x".repeat(4_097) }),
    /bounded non-empty request/u,
  );
});

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      },
    }),
    { status: 200 },
  );
}

async function waitForCompletion(
  service: ChatCompletionsRunService,
  runId: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for streamed completion")),
      1_000,
    );
    const unsubscribe = service.subscribe(runId, (event) => {
      if (event.type === "run.completed") {
        clearTimeout(timeout);
        unsubscribe();
        resolve();
      }
    });
  });
}
