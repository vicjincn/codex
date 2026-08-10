import assert from "node:assert/strict";
import test from "node:test";

import {
  desktopWorkspacePaths,
  validatedExternalUrl,
} from "../src/security.js";

test("allows only credential-free HTTP(S) external URLs", () => {
  assert.equal(
    validatedExternalUrl("https://example.com/docs?q=ews"),
    "https://example.com/docs?q=ews",
  );
  assert.equal(validatedExternalUrl("http://127.0.0.1:4318/health"), undefined);
  assert.equal(
    validatedExternalUrl("https://user:secret@example.com"),
    undefined,
  );
  assert.equal(validatedExternalUrl("javascript:alert(1)"), undefined);
  assert.equal(validatedExternalUrl("file:///etc/passwd"), undefined);
});

test("resolves only checkout-owned desktop runtime paths", () => {
  assert.deepEqual(desktopWorkspacePaths("/workspace/EWS-Codex"), {
    workspace: "/workspace/EWS-Codex",
    runtimeBinary: "/workspace/EWS-Codex/codex-rs/target/release/codex",
    gatewayEntry: "/workspace/EWS-Codex/product/gateway/dist/src/main.js",
    webRoot: "/workspace/EWS-Codex/product/web/dist",
  });
  assert.throws(
    () => desktopWorkspacePaths("relative/workspace"),
    /absolute EWS-runtime workspace/u,
  );
});
