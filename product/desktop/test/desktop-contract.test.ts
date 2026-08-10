import assert from "node:assert/strict";
import test from "node:test";

import { parseDeepLink, parseNotification } from "../src/desktop-contract.js";

test("accepts only bounded notification metadata", () => {
  assert.deepEqual(
    parseNotification({ title: "EWS-runtime", body: "任务已完成" }),
    { title: "EWS-runtime", body: "任务已完成" },
  );
  assert.throws(
    () =>
      parseNotification({ title: "EWS-runtime", body: "完成", secret: true }),
    /notification/u,
  );
  assert.throws(
    () => parseNotification({ title: "EWS-runtime", body: "a".repeat(201) }),
    /notification/u,
  );
});

test("accepts only product conversation deep links", () => {
  assert.equal(
    parseDeepLink(
      "ews-runtime://conversation/conversation_AuvBwtHS2XuBDKpZ0fRa",
    ),
    "conversation_AuvBwtHS2XuBDKpZ0fRa",
  );
  assert.equal(parseDeepLink("ews-runtime://settings"), undefined);
  assert.equal(parseDeepLink("file:///private/path"), undefined);
});
