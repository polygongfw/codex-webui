import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { isStoredPassword } from "./server-security.js";

export type StoredPassword = {
  version: 1;
  algorithm: "scrypt";
  salt: string;
  hash: string;
};

export function passwordStorePath(env: NodeJS.ProcessEnv = process.env) {
  if (env.CODEX_WEBUI_AUTH_STORE) return resolve(env.CODEX_WEBUI_AUTH_STORE);
  const codexHome = env.CODEX_HOME || join(homedir(), ".codex");
  return join(codexHome, "codex-webui-auth.json");
}

export function loadStoredPassword(path: string): StoredPassword | null {
  try {
    const meta = lstatSync(path);
    if (meta.isSymbolicLink() || !meta.isFile()) {
      throw new Error(`Invalid Codex WebUI password store: ${path}`);
    }
  } catch (error: any) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const raw = readFileSync(path, "utf8");
  const credential = JSON.parse(raw);
  if (!isStoredPassword(credential)) throw new Error(`Invalid Codex WebUI password store: ${path}`);
  return credential;
}

export function saveStoredPassword(path: string, credential: StoredPassword) {
  if (!isStoredPassword(credential)) throw new Error("Invalid stored password credential");
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.codex-webui-auth.${process.pid}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(credential, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    chmodSync(temp, 0o600);
    // Hard-link atomically publishes the complete file without overwriting an existing store.
    linkSync(temp, path);
    chmodSync(path, 0o600);
  } finally {
    try { unlinkSync(temp); } catch {}
  }
}
