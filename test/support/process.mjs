import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";

const systemFetch = globalThis.fetch;
const systemWait = timers.setTimeout;

export function installFetch(fetch = systemFetch) {
  globalThis.fetch = fetch;
}

export function installWait(wait = systemWait) {
  timers.setTimeout = wait;
  syncBuiltinESMExports();
}

export function replaceFetch(t, fetch) {
  installFetch(fetch);
  t.after(() => installFetch());
}

export function replaceWaits(t, wait) {
  installWait(wait);
  t.after(() => installWait());
}
