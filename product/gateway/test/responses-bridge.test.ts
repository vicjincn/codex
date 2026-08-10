import assert from "node:assert/strict";
import test from "node:test";

import { chatProviderProfileFor } from "../src/chat-provider-profile.js";
import { createResponsesBridge } from "../src/responses-bridge.js";

test("translates a Codex Responses stream to an external chat completion without leaking its key", async () => {
  let upstreamRequest: { body?: unknown; headers?: HeadersInit } | undefined;
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    createResponseId: () => "resp_bridge",
    fetchFn: async (_url, init) => {
      upstreamRequest = {
        body: JSON.parse(String(init?.body)),
        headers: init?.headers,
      };
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，世界"}}]}\n\n',
        "data: [DONE]\n\n",
      ]);
    },
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "ignored-by-bridge",
        instructions: "你是 Codex。",
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
        stream: true,
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"type":"response\.created"/u);
    assert.match(stream, /"delta":"你好"/u);
    assert.match(stream, /"delta":"，世界"/u);
    assert.match(stream, /"type":"response\.output_item\.done"/u);
    assert.match(stream, /"text":"你好，世界"/u);
    assert.match(stream, /"type":"response\.completed"/u);
    assert.doesNotMatch(stream, /provider-secret/u);

    assert.deepEqual(upstreamRequest?.body, {
      model: "hy3",
      messages: [
        { role: "system", content: "你是 Codex。" },
        { role: "user", content: "请回答" },
      ],
      stream: true,
    });
    assert.equal(
      new Headers(upstreamRequest?.headers).get("authorization"),
      "Bearer provider-secret",
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("redacts provider credentials from a failed upstream request", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () => {
      throw new Error("api_key=provider-secret");
    },
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /provider credential/u);
    assert.doesNotMatch(stream, /provider-secret/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("completes when the upstream closes immediately after its final done marker", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"完成"}}]}\n\n',
        "data: [DONE]",
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"type":"response\.completed"/u);
    assert.doesNotMatch(stream, /"type":"response\.failed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("completes a standard stream that ends with a stop finish reason", async () => {
  const diagnostics: unknown[] = [];
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"text":"完成"/u);
    assert.match(stream, /"type":"response\.completed"/u);
    assert.doesNotMatch(stream, /"type":"response\.failed"/u);
    assert.deepEqual(diagnostics, [
      {
        type: "response.completed",
        profile: "openai-compatible",
        completion: "finish-reason",
      },
    ]);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("decodes a multi-line SSE record split across network chunks", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[\n',
        'data: {"delta":{"content":"多行"},"finish_reason":"stop"}]}\n\n',
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"text":"多行"/u);
    assert.match(stream, /"type":"response\.completed"/u);
    assert.doesNotMatch(stream, /"type":"response\.failed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("preserves a tool name when later streaming deltas use an empty name", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell","arguments":"{\\"command\\":\\"pwd"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"","arguments":"\\"}"}}]}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"name":"shell"/u);
    assert.match(stream, /"type":"response\.completed"/u);
    assert.doesNotMatch(stream, /"type":"response\.failed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("merges a tool call continuation that omits its index", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell","arguments":"{\\"command\\":\\"pwd"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"arguments":"\{\\"command\\":\\"pwd\\"\}"/u);
    assert.match(stream, /"type":"response\.completed"/u);
    assert.doesNotMatch(stream, /"type":"response\.failed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("does not send tools to a text-only provider profile", async () => {
  let upstreamBody: unknown;
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    profile: chatProviderProfileFor("text-only"),
    fetchFn: async (_url, init) => {
      upstreamBody = JSON.parse(String(init?.body));
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"已回答"},"finish_reason":"stop"}]}\n\n',
      ]);
    },
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
        tools: [
          {
            type: "function",
            name: "shell",
            parameters: { type: "object" },
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    assert.deepEqual(upstreamBody, {
      model: "hy3",
      messages: [{ role: "user", content: "请回答" }],
      stream: true,
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("rejects parallel tool calls for a single-tool-call profile", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    profile: chatProviderProfileFor("single-tool-call"),
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell","arguments":"{}"}},{"index":1,"id":"call_2","function":{"name":"shell","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n',
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"type":"response\.failed"/u);
    assert.doesNotMatch(stream, /"type":"response\.completed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("fails closed when a provider streams malformed tool arguments", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell","arguments":"not-json"}}]},"finish_reason":"tool_calls"}]}\n\n',
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"type":"response\.failed"/u);
    assert.doesNotMatch(stream, /"type":"response\.completed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("fails closed when a tool call exceeds the argument size limit", async () => {
  const argumentsText = JSON.stringify({ command: "x".repeat(65_536) });
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call_1",
                    function: { name: "shell", arguments: argumentsText },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        })}\n\n`,
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"type":"response\.failed"/u);
    assert.doesNotMatch(stream, /"type":"response\.completed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("fails closed when a provider exceeds the tool call count limit", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: Array.from({ length: 129 }, (_, index) => ({
                  index,
                  id: `call_${index}`,
                  function: { name: "shell", arguments: "{}" },
                })),
              },
              finish_reason: "tool_calls",
            },
          ],
        })}\n\n`,
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /"type":"response\.failed"/u);
    assert.doesNotMatch(stream, /"type":"response\.completed"/u);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("fails closed when streamed output exceeds the response size limit", async () => {
  const bridge = createResponsesBridge({
    baseUrl: "https://models.example/v2",
    apiKey: "provider-secret",
    model: "hy3",
    fetchFn: async () =>
      sseResponse([
        `data: ${JSON.stringify({
          choices: [
            {
              delta: { content: "x".repeat(65_537) },
              finish_reason: "stop",
            },
          ],
        })}\n\n`,
      ]),
  });
  const baseUrl = await listen(bridge);

  try {
    const response = await fetch(`${baseUrl}/v1/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        input: [
          {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "请回答" }],
          },
        ],
      }),
    });

    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.equal(stream.includes('"type":"response.failed"'), true);
    assert.equal(stream.includes('"type":"response.completed"'), false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      bridge.close((error) => (error ? reject(error) : resolve())),
    );
  }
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

async function listen(
  server: ReturnType<typeof createResponsesBridge>,
): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}
