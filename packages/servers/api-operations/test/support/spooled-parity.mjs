import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { executorSettings, validateValue } from "@spotultra/server-core";
import { contractOf, liveOperations } from "./generate.mjs";

const classified = JSON.parse(readFileSync(new URL("../fixtures/spooled-parity.json", import.meta.url), "utf8"));
const limits = executorSettings.limits.requests;
const unavailable = "spooled_check_unavailable";

export function registerSpooledParityTests({ ceiling }) {
  function texts(visit) {
    for (const id of liveOperations) {
      const contract = contractOf(id);
      for (const parameter of contract.parameters ?? []) visit(parameter.schema ?? parameter);
      if (contract.body) { visit(contract.body.root); for (const member of contract.body.members ?? []) visit(member); }
    }
  }

  function walk(descriptor, found) {
    if (descriptor === null || typeof descriptor !== "object") return;
    found(descriptor);
    for (const member of descriptor.members ?? []) walk(member, found);
    if (descriptor.items) walk(descriptor.items, found);
  }

  function verdict(value, descriptor, spooled) {
    const violations = [];
    const token = "f".repeat(32);
    const standIn = { characters: value.length, placeholders: 0, sha256: createHash("sha256").update(value).digest("hex"), text: () => Buffer.byteLength(value) <= ceiling ? value : undefined };
    validateValue(spooled ? token : value, descriptor, "body:text", "text", violations, limits, spooled ? new Map([[token, standIn]]) : undefined);
    return violations.map((entry) => [entry.code, entry.bound ?? null]).sort();
  }

  test("every key a live contract sets on a text member and every text format it names is classified, so a new content check cannot arrive unreviewed", () => {
    const keys = new Set();
    const formats = new Set();
    texts((root) => walk(root, (descriptor) => {
      if (["string", "binary", "dynamic_scalar", "discriminated_scalar"].includes(descriptor.type)) for (const key of Object.keys(descriptor)) keys.add(`${descriptor.type}:${key}`);
      if (descriptor.type === "string" && typeof descriptor.format === "string") formats.add(descriptor.format);
    }));
    assert.deepEqual([...keys].sort(), Object.keys(classified.descriptor_keys).sort());
    assert.deepEqual([...formats].sort(), classified.formats);
  });

  test("each content check gives a spooled text the verdict of the same text in memory within the ceiling, and past it either that verdict or check unavailable, never acceptance of an invalid value", () => {
    const sizes = [80, ceiling - 64, ceiling + 64];
    const pad = (text, size, fill = "a") => text + fill.repeat(Math.max(0, size - text.length));
    const cases = [
      [{ type: "string", pattern: "^[a-z]+$" }, (size) => [pad("", size), pad("", size) + "1"]],
      [{ type: "string", format: "uuid" }, (size) => ["00000000-0000-4000-8000-000000000001", pad("00000000-0000-4000-8000-000000000001", size, "0")]],
      [{ type: "string", format: "uri" }, (size) => [pad("https://example.com/", size), pad("not a uri ", size, " ")]],
      [{ type: "string", format: "date-time" }, (size) => ["2026-11-27T08:00:00Z", pad("2026-11-27T08:00:00Z", size, "x")]],
      [{ type: "string", format: "byte" }, (size) => [Buffer.alloc(Math.floor(size / 4) * 3, 7).toString("base64"), pad("====", size, "a")]],
      [{ type: "string", max_length: 40000 }, (size) => ["\u{1F600}".repeat(Math.floor(size / 8)), "\u{1F600}".repeat(Math.ceil(size / 2))]],
      [{ type: "string", min_length: 40000 }, (size) => ["\u{1F600}".repeat(Math.ceil(size / 2)), "\u{1F600}".repeat(Math.floor(size / 8))]],
      [{ type: "string", pattern: "^[a-z]+$", max_length: 1000 }, (size) => ["abc", pad("", size) + "1"]],
      [{ type: "string", nullable: true, pattern: "^[a-z]+$" }, (size) => [pad("", size), pad("", size) + "1"]],
    ];
    for (const size of sizes) {
      const long = pad("", size);
      cases.push([{ type: "string", permitted_values: ["short", long] }, () => [long, `${long}b`]]);
      cases.push([{ type: "string", not_values: [long] }, () => [`${long}b`, long]]);
    }
    let compared = 0;
    for (const [descriptor, values] of cases) {
      for (const size of sizes) {
        for (const value of values(size)) {
          const inMemory = verdict(value, descriptor, false);
          const spooled = verdict(value, descriptor, true);
          const label = `${JSON.stringify(descriptor).slice(0, 80)} at ${Buffer.byteLength(value)} bytes`;
          if (Buffer.byteLength(value) <= ceiling) assert.deepEqual(spooled, inMemory, label);
          else if (JSON.stringify(spooled) !== JSON.stringify(inMemory)) {
            assert.ok(spooled.length > 0, `${label}: accepted past the ceiling`);
            assert.ok(spooled.every(([code]) => code === unavailable) || inMemory.length > 0, `${label}: refused for another reason`);
          }
          compared += 1;
        }
      }
    }
    assert.ok(compared > 50);
  });
}
