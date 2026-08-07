import assert from "node:assert/strict";
import test from "node:test";

import type { BrowserVisibleRunEvent } from "@ews/contracts";

import { createHttpServer } from "../src/http-server.js";
import type {
  BrowserRunService,
  Conversation,
  ConversationSummary,
  PublicRun,
  StartRunInput,
} from "../src/run-service.js";
import type { BrowserSkill } from "../src/skill-catalog.js";

test("accepts a product conversation ID without accepting browser-supplied history", async () => {
  const service = new CapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const response = await fetch(`${origin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        request: "继续回答",
        conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
      }),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), {
      runId: "run_01J0HTTP",
      conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    });
    assert.deepEqual(service.input, {
      request: "继续回答",
      conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    });
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("projects Codex conversation management through product routes", async () => {
  const service = new CapturingService();
  const server = createHttpServer(service);
  const origin = await listen(server);

  try {
    const list = await fetch(`${origin}/api/conversations`);
    assert.deepEqual(await list.json(), {
      conversations: service.conversations,
    });

    const [conversation] = service.conversations;
    assert.ok(conversation);
    const read = await fetch(`${origin}/api/conversations/${conversation.id}`);
    assert.deepEqual(await read.json(), { conversation: service.conversation });

    const rename = await fetch(
      `${origin}/api/conversations/${conversation.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "重命名后的对话" }),
      },
    );
    assert.equal(rename.status, 204);
    assert.equal(service.renamedTo, "重命名后的对话");

    const archive = await fetch(
      `${origin}/api/conversations/${conversation.id}/archive`,
      { method: "POST" },
    );
    assert.equal(archive.status, 204);
    assert.equal(service.archived, conversation.id);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

class CapturingService implements BrowserRunService {
  input: StartRunInput | undefined;
  renamedTo: string | undefined;
  archived: string | undefined;
  readonly conversations: ConversationSummary[] = [
    {
      id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
      title: "研究计划",
      createdAt: "2026-08-07T00:00:00.000Z",
      updatedAt: "2026-08-07T00:01:00.000Z",
    },
  ];
  readonly conversation: Conversation = {
    id: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    title: "研究计划",
    createdAt: "2026-08-07T00:00:00.000Z",
    updatedAt: "2026-08-07T00:01:00.000Z",
    messages: [{ role: "user", content: "第一轮问题" }],
  };

  async createRun(input: StartRunInput): Promise<PublicRun> {
    this.input = input;
    return {
      runId: "run_01J0HTTP",
      conversationId: "conversation_AuvBwtHS2XuBDKpZ0fRa",
    };
  }

  eventsFor(_runId: string): readonly BrowserVisibleRunEvent[] {
    return [];
  }

  async listConversations(): Promise<ConversationSummary[]> {
    return this.conversations;
  }

  async readConversation(_conversationId: string): Promise<Conversation> {
    return this.conversation;
  }

  async renameConversation(
    _conversationId: string,
    title: string,
  ): Promise<void> {
    this.renamedTo = title;
  }

  async archiveConversation(conversationId: string): Promise<void> {
    this.archived = conversationId;
  }

  async interrupt(_runId: string): Promise<void> {
    return undefined;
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
