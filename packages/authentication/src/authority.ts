import { authenticationConfig } from "./config.js";

const { authority } = authenticationConfig;

export function authorityOrigin(value: string): URL | undefined {
  let origin: URL;
  try {
    origin = new URL(value);
  } catch {
    return undefined;
  }
  const refused = origin.protocol !== authority.protocol || origin.username || origin.password || origin.pathname !== authority.root_path || origin.search || origin.hash;
  return refused ? undefined : origin;
}

export function tenantAuthority(origin: URL, tenantId: string): string {
  return new URL(tenantId.toLowerCase(), origin).href;
}
