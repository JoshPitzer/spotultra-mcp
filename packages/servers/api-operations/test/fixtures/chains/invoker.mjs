import { createHash } from "node:crypto";
import { operations } from "./catalog.mjs";

export function fakeInvoker(handlers) {
  const sent = [];
  const composed = [];
  const uncertain = new Set();
  const released = [];
  return {
    sent,
    composed,
    released,
    uncertain(entry) {
      return entry.effect === "write" && uncertain.has(entry.sha256);
    },
    uncertainDecision() { return undefined; },
    async compose(target) {
      const id = `${target.plane}/${target.id}`;
      const refused = handlers.refuseCompose?.(id, target.values);
      if (refused) return { error: refused === true ? { code: "invalid_input" } : refused };
      const value = { plane: target.plane, id: target.id, effect: operations[id].effect, display: { method: operations[id].effect === "read" ? "GET" : "POST", url: `https://fixture.test/${id}`, body: target.values }, sha256: createHash("sha256").update(JSON.stringify([id, target.values])).digest("hex") };
      composed.push({ id, values: target.values });
      return { composed: value };
    },
    async send(entry, invocationContext) {
      const id = `${entry.plane}/${entry.id}`;
      sent.push({ id, values: entry.display.body, account: invocationContext.account_id });
      const handler = handlers[id];
      if (!handler) throw new Error(`no handler for ${id}`);
      const outcome = await handler(entry.display.body, sent.filter((call) => call.id === id).length, entry);
      if (outcome.status === "uncertain") uncertain.add(entry.sha256);
      return outcome;
    },
    async resume(next) {
      const id = `${next.composed.plane}/${next.composed.id}`;
      sent.push({ id, resumed: true });
      return handlers.resume(next);
    },
    release(entry) { released.push(`${entry.plane}/${entry.id}`); },
  };
}
