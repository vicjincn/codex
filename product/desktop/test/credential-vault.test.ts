import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CredentialVault } from "../src/credential-vault.js";

const encryption = {
  available: () => true,
  encrypt: (value: string) => Buffer.from(`sealed:${value}`, "utf8"),
  decrypt: (value: Buffer) => value.toString("utf8").replace(/^sealed:/u, ""),
};

test("persists and restores only an encrypted provider token", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-credential-vault-"));
  const file = join(root, "credentials.v1.json");
  const vault = new CredentialVault(file, encryption);

  try {
    assert.equal(
      await vault.providerToken("provider-secret"),
      "provider-secret",
    );
    const stored = await readFile(file, "utf8");
    assert.doesNotMatch(stored, /provider-secret/u);

    assert.equal(
      await new CredentialVault(file, encryption).providerToken(undefined),
      "provider-secret",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("does not persist when system encryption is unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-credential-vault-"));
  const file = join(root, "credentials.v1.json");
  const vault = new CredentialVault(file, {
    ...encryption,
    available: () => false,
  });

  try {
    assert.equal(
      await vault.providerToken("ephemeral-token"),
      "ephemeral-token",
    );
    await assert.rejects(readFile(file), /ENOENT/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("rejects malformed environment and encrypted values without leaking them", async () => {
  const root = await mkdtemp(join(tmpdir(), "ews-credential-vault-"));
  const file = join(root, "credentials.v1.json");
  const vault = new CredentialVault(file, encryption);

  try {
    await assert.rejects(
      vault.providerToken("unsafe\nsecret"),
      /provider token/u,
    );
    assert.equal(await vault.providerToken(undefined), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
