import assert from "node:assert/strict";
import test from "node:test";
import texts from "../config/runs/texts.json" with { type: "json" };

const writeOnly = [
  "files_unavailable", "record_review_changed", "sign_in_not_sent", "approval_changed", "uncertain", "steps_after_accepted",
  "set_confirmed_later_one", "set_confirmed_later", "later_write_refused", "discarded", "discarded_after_writes", "uncertain_restart",
];
const ofTheRequest = ["converted", "step_not_sent", "compose_violations/members_exclusive", "identity_unsendable_record", "identity_unsendable_set", "identity_unsendable"];
const sending = /\b(?:sent|send|sends|sending|resent|unsent|write|writes|written|wrote)\b/iu;
const asRead = (text) => texts.read_wording.reduce((said, pair) => said.split(pair.of_a_write).join(pair.of_a_read), text);

function sentences(value, key = "") {
  if (typeof value === "string") return [[key, value]];
  if (Array.isArray(value)) return value.every((part) => typeof part === "string") ? [[key, value.join("\u2026")]] : value.flatMap((part, index) => sentences(part, `${key}/${index}`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([name, part]) => sentences(part, key.length ? `${key}/${name}` : name));
}

test("no run text speaks of sending or writing once it is worded for a read, except the texts only a write reaches and those that speak of the request itself", () => {
  const { read_wording: _pairs, ...rest } = texts;
  const left = sentences(rest).filter(([, text]) => sending.test(asRead(text))).map(([key]) => key).sort();
  assert.deepEqual(left, [...writeOnly, ...ofTheRequest].sort());
});

test("the messages a read can end with are worded for a read", () => {
  const said = (key) => asRead(Array.isArray(texts[key]) ? texts[key].join("\u2026") : texts[key]);
  assert.match(said("records_failed"), /The other records are done\.$/u);
  assert.equal(said("cancelled"), "The run was cancelled with cancel. Nothing more is read.");
  assert.match(said("sign_in_paused"), /Nothing more was read\..*nothing already read is read again\.$/u);
  assert.match(said("work_failed"), /nothing it already read is read again\. The error: $/u);
  assert.match(said("records_changed"), /Nothing was read again\. Plan the remaining work as a new run\.$/u);
  assert.match(said("budget_pause"), /nothing is read again\.$/u);
  for (const key of ["records_failed", "cancelled", "sign_in_paused", "work_failed", "records_changed", "budget_pause", "scope_not_ready"]) assert.doesNotMatch(said(key), sending, key);
});

test("every pair of the read wording still matches a run text, so no pair is left behind when a text changes", () => {
  const { read_wording: pairs, ...rest } = texts;
  const all = sentences(rest).map(([, text]) => text);
  for (const pair of pairs) assert.ok(all.some((text) => text.includes(pair.of_a_write)), JSON.stringify(pair.of_a_write));
});
