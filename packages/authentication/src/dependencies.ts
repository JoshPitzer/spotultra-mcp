import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authenticationConfig } from "./config.js";
import { cacheProtection } from "./configuration.js";

const { dependencies, platforms } = authenticationConfig;

export type DependencyState = "loaded" | "failed" | "unsupported";

export interface DependencyHealth {
  readonly state: DependencyState;
  readonly protection: string | null;
  readonly reason?: string;
}

type Extensions = typeof import("@azure/msal-node-extensions");

async function verifyDataProtection(extensions: Extensions): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), dependencies.probe_prefix));
  try {
    const loggerOptions = { loggerCallback: () => undefined, piiLoggingEnabled: false };
    const persistence = await extensions.FilePersistenceWithDataProtection.create(join(directory, dependencies.probe_file), extensions.DataProtectionScope.CurrentUser, undefined, loggerOptions);
    if (!await persistence.verifyPersistence()) throw new Error(dependencies.unverified);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function dependencyHealth(): Promise<DependencyHealth> {
  const protection = cacheProtection();
  if (protection === null) return { state: "unsupported", protection };
  try {
    const [, extensions] = await Promise.all([import("@azure/msal-node"), import("@azure/msal-node-extensions")]);
    if (process.platform === platforms.names.windows) await verifyDataProtection(extensions);
    return { state: "loaded", protection };
  } catch (error) {
    return { state: "failed", protection, reason: error instanceof Error ? error.message : String(error) };
  }
}
