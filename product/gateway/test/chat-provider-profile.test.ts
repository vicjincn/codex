import assert from "node:assert/strict";
import test from "node:test";

import { chatProviderProfileFor } from "../src/chat-provider-profile.js";

test("defaults to the OpenAI-compatible provider contract", () => {
  assert.deepEqual(chatProviderProfileFor(), {
    name: "openai-compatible",
    supportsTools: true,
    supportsParallelToolCalls: true,
  });
});

test("rejects an unknown provider profile", () => {
  assert.throws(() => chatProviderProfileFor("constructor"));
});
