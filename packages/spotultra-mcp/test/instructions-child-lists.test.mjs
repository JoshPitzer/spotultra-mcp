import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const topic = (name) => readFile(new URL(`../config/instructions/servers/rest-api/plans/${name}.md`, import.meta.url), "utf8");

test("the child-list topic says a child list is one row with a count, and expand or operation_describe gives its conditions", async () => {
  const text = await topic("sets/child-lists");
  assert.doesNotMatch(text, /The entry of such a list gives the names of its conditions/u);
  assert.match(text, /`conditions` \(how many conditions that list has\)/u);
  assert.match(text, /`expand: \[\{"list": "<key under lists>", "child": "<member>"\}\]`/u);
  assert.match(text, /`plan_sha256` stay the same/u);
  assert.match(text, /`expand_with`/u);
  assert.match(text, /`latest: true`/u);
  assert.match(text, /`incomplete`.*`complete_below`.*`retained_from`/su);
  assert.match(text, /`complete_below`[^\n]*a date bound does not change that/u);
  assert.match(text, /`retained_from`[^\n]*only there does a date bound help/u);
  assert.match(text, /A `where` that finds a match is decided, and so is `latest_where`[^\n]*`includes_newest`/u);
  assert.match(text, /operation_describe/u);
});

test("the sets topic describes condition_forms by sha256, value_sets and the goal step's echo of its own conditions", async () => {
  const text = await topic("sets");
  assert.match(text, /`condition_forms\.texts`/u);
  assert.match(text, /`condition_forms_seen`/u);
  assert.match(text, /`value_sets`.*`values_in`/su);
  assert.match(text, /step's `where`, with `mapped_from`/u);
});
