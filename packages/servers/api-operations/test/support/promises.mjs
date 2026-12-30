import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

export async function pending(promise) {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  await setImmediate();
  assert.equal(settled, false);
}
