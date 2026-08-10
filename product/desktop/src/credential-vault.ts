import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

type SystemEncryption = {
  available(): boolean;
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
};

type StoredCredentials = {
  version: 1;
  providerToken: string;
};

/** Stores the provider token with Electron's OS-backed safe storage. */
export class CredentialVault {
  constructor(
    private readonly file: string,
    private readonly encryption: SystemEncryption,
  ) {}

  async providerToken(
    environmentValue: string | undefined,
  ): Promise<string | undefined> {
    if (environmentValue !== undefined) {
      const token = requireProviderToken(environmentValue);
      if (this.encryption.available()) await this.persist(token);
      return token;
    }
    if (!this.encryption.available()) return undefined;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.file, "utf8"));
      if (!isStoredCredentials(parsed)) return undefined;
      const encrypted = decodeBase64(parsed.providerToken);
      return requireProviderToken(this.encryption.decrypt(encrypted));
    } catch {
      return undefined;
    }
  }

  private async persist(token: string): Promise<void> {
    const stored: StoredCredentials = {
      version: 1,
      providerToken: this.encryption.encrypt(token).toString("base64"),
    };
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(stored), {
      encoding: "utf8",
      mode: 0o600,
    });
    await rename(temporary, this.file);
  }
}

function requireProviderToken(value: string): string {
  if (
    value.length === 0 ||
    value.length > 16_384 ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error("Invalid provider token");
  }
  return value;
}

function isStoredCredentials(value: unknown): value is StoredCredentials {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 2 &&
    "version" in value &&
    value.version === 1 &&
    "providerToken" in value &&
    typeof value.providerToken === "string"
  );
}

function decodeBase64(value: string): Buffer {
  if (
    value.length === 0 ||
    value.length > 32_768 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      value,
    )
  ) {
    throw new Error("Invalid encrypted credential");
  }
  return Buffer.from(value, "base64");
}
