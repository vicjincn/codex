import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { DesktopWebServer } from "../src/web-server.js";

test("serves the built renderer with CSP and proxies only API requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-desktop-web-"));
  await mkdir(join(root, "assets"));
  await writeFile(
    join(root, "index.html"),
    "<main>EWS renderer</main>",
    "utf8",
  );
  await writeFile(join(root, "assets", "app.js"), "console.log('ews')", "utf8");
  const gateway = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ path: request.url }));
  });
  const gatewayOrigin = await listen(gateway);
  const desktop = new DesktopWebServer({
    webRoot: root,
    gatewayOrigin,
    port: 0,
  });

  try {
    const origin = await desktop.start();
    const page = await fetch(origin);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /EWS renderer/u);
    assert.match(
      page.headers.get("content-security-policy") ?? "",
      /default-src 'self'/u,
    );

    const api = await fetch(`${origin}/api/runtime?detail=safe`);
    assert.deepEqual(await api.json(), {
      path: "/api/runtime?detail=safe",
    });

    const script = await fetch(`${origin}/assets/app.js`);
    assert.equal(
      script.headers.get("content-type"),
      "text/javascript; charset=utf-8",
    );

    const route = await fetch(`${origin}/conversation/example`);
    assert.equal(route.status, 200);
    assert.match(await route.text(), /EWS renderer/u);

    const missingAsset = await fetch(`${origin}/assets/missing.js`);
    assert.equal(missingAsset.status, 404);

    const rejectedMethod = await fetch(`${origin}/api/runtime`, {
      method: "OPTIONS",
    });
    assert.equal(rejectedMethod.status, 405);
  } finally {
    await desktop.close();
    await close(gateway);
    await rm(root, { recursive: true, force: true });
  }
});

async function listen(
  server: ReturnType<typeof createServer>,
): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("missing address");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
