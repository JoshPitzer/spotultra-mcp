import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sample } from "./support/builders.mjs";
import { corpusRuntime, corpusSweep, signal } from "./support/corpus.mjs";
import { answered, listed } from "./support/driver.mjs";
import { answersOffered, everyAt, holds, stubRecords } from "./support/offers.mjs";
import { expandedForm } from "./support/form-replies.mjs";
import { guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { listParts } from "./support/list-elements.mjs";
import { planOf } from "./support/plan-groups.mjs";
import { settledRun, writeRows } from "./support/runs.mjs";
import { fakeService } from "./support/service.mjs";

const expected = JSON.parse(await readFile(new URL("./support/offered-unsent.json", import.meta.url), "utf8"));
const selectorOf = (id, offer) => offer.ref.includes("/choice:") ? valueSourceOf(id).choices.find((choice) => choice.at === offer.member)?.selected_by?.member : undefined;

function sentIn(body, member, value, beside) {
  if (typeof body === "string" && body.startsWith("<")) {
    const name = member.slice(member.search(/[^:.]+$/u));
    return body.includes(`<${name}>${typeof value === "object" ? "" : value}</${name}>`);
  }
  const path = member.slice("body:".length);
  const sent = path === "$root" ? [body, body.data] : everyAt(body, path);
  const given = Array.from({ length: beside ? 0 : member.split("[].").length - 1 }).reduce((inner) => Array.isArray(inner) ? inner[0] : inner, value);
  return sent.some((entry) => holds(entry, given));
}

function sentIdentities(bodies, { member, sends }) {
  const sent = bodies.flatMap((body) => everyAt(body, member.slice("body:".length))).flat(9);
  return sends.filter((identity) => !sent.includes(identity));
}

function reasonOf(text) {
  return text.replace(/^g\d+(?:\/\S+)?(?:, g\d+\/\S+)*: /u, "").replace(/\.$/u, "").split(/\. /u)[0].replace(/"[^"]*"|\S*[:/[\].]\S*\w|\(\w+_\w+\)|\d+/gu, "…");
}

function besideList(id, form, { list, member, answer }, selector) {
  if (list === undefined) return {};
  const within = `${list.ref.slice(list.ref.indexOf("/") + 1)}[].`;
  const own = (selector ?? member).slice(within.length);
  const parts = listParts(id, form, list, selector === undefined ? {} : { [own]: String(answer.branch) });
  const selecting = Object.entries(parts.rules.by_value).find(([, values]) => Object.values(values).some((members) => members.has(own)));
  const chosen = selecting === undefined ? parts : listParts(id, form, list, { [selecting[0]]: Object.entries(selecting[1]).find(([, members]) => members.has(own))[0], ...(selector === undefined ? {} : { [own]: String(answer.branch) }) });
  const others = chosen.taken.filter((entry) => entry !== own);
  return others.length === 0 ? {} : { [list.ref]: { each: [chosen.element(others)] } };
}

function anchored(id, anchor, identity) {
  if (anchor === undefined) return {};
  const step = anchor.slice(0, anchor.indexOf("/") + 1);
  const branches = (valueSourceOf(id).choices ?? []).flatMap(({ at, branches: all }) => all.filter((branch) => branch.members.includes(anchor.slice(step.length))).slice(0, 1).map((branch) => [`${step}choice:${at}`, { branch: branch.name ?? branch.value }]));
  return { [anchor]: { id: String(identity ?? guid(2)) }, ...Object.fromEntries(branches) };
}

async function companions(api, id, form, preset, seen) {
  for (;;) {
    const refusal = await planOf(api, { goal: { operations: [id] }, answers: preset }).then(() => undefined, (error) => error);
    const missing = [...refusal?.message.matchAll(/(\S+) is required and has no value/gu) ?? []].map(([, path]) => `body:${path.replace(/\[\d+\]/gu, "[]")}`).filter((member) => !Object.hasOwn(preset, `g1/${member}`) && listed(form, member) !== undefined);
    if (missing.length === 0) return refusal;
    for (const member of missing) {
      const found = listed(form, member);
      const identity = valueSourceOf(id).members.find((entry) => entry.member === member)?.kind === "identity";
      preset[`g1/${member}`] = !identity ? { value: found.nest(sample(found.descriptor, member.split(".").at(-1))) } : member.includes("[]") ? { each: [{ id: guid(3) }] } : { id: guid(3) };
      seen.companions += 1;
    }
  }
}

test("every ref and form a plan offers is accepted in that form together with the list it stands in; each answer for the body is in the body composed, and those that reach none are the expected ones", corpusSweep, async (t) => {
  const files = await mkdtemp(join(tmpdir(), "sweep-offered-"));
  await writeFile(join(files, "sent.txt"), "sent");
  t.after(() => rm(files, { recursive: true, force: true }));
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls), { files_root: files });
  const seen = { operations: 0, offered: 0, accepted: 0, beside_list: 0, companions: 0, in_body: 0, identities: 0, outside_body: 0 };
  const refused = [];
  const lost = [];
  const unsent = {};
  for (const id of liveOperations) {
    const bare = await planOf(api, { goal: { operations: [id] }, answers: {} });
    const form = expandedForm(await operationHandlers.operation_form(api, { id }));
    const described = new Map(valueSourceOf(id).members.map((member) => [member.member, member]));
    seen.operations += 1;
    for (const offer of answersOffered(bare, form, described)) {
      const label = `${id} ${offer.ref} ${JSON.stringify(offer.answer)}`;
      const unbuilt = (reason) => { (unsent[reason] ??= []).push(label); };
      seen.offered += 1;
      if (offer.answer === undefined || offer.credential) { unbuilt("no sample value"); continue; }
      const selector = selectorOf(id, offer);
      const beside = besideList(id, form, offer, selector);
      const anchor = offer.answer.from_record?.set;
      const copied = anchor === undefined ? undefined : stubRecords(described.get(anchor.slice(anchor.indexOf("/") + 1)).source)[0];
      const sends = (offer.copies === undefined ? offer.sends ?? [] : [copied?.at(offer.copies)]).filter((identity) => identity !== undefined);
      const preset = { ...anchored(id, anchor, copied?.identity), ...beside, [offer.ref]: offer.answer };
      const refusal = await companions(api, id, form, preset, seen);
      if (refusal?.message.includes("the composer answered")) { unbuilt(reasonOf(refusal.message)); continue; }
      if (refusal !== undefined) { refused.push(`${label}: ${refusal.message.slice(0, 300)}`); continue; }
      seen.accepted += 1;
      seen.beside_list += Object.keys(beside).length;
      const given = [...Object.entries(beside).map(([ref, { each }]) => [ref.slice(ref.indexOf("/") + 1), each]), ...(offer.answer.value !== undefined && offer.member.startsWith("body:") ? [[offer.member, offer.answer.value]] : []), ...(offer.answer.file !== undefined && offer.member.startsWith("body:") ? [[offer.member, { file: offer.answer.file }]] : []), ...(selector === undefined ? [] : [[selector, offer.answer.branch]])];
      const identities = offer.member.startsWith("body:") && (offer.sends ?? offer.copies) !== undefined;
      if (given.length === 0 && !identities) { seen.outside_body += 1; continue; }
      if (identities && sends.length === 0) { unbuilt("the stub holds no such identity"); continue; }
      const settle = () => answered(api, [id], { set: false, files: true, preset }).catch((error) => ({ refusal: error }));
      let made = await settle();
      if (made.refusal !== undefined && made.answers !== undefined && await companions(api, id, form, Object.assign(preset, made.answers), seen) === undefined) made = await settle();
      if (made.refusal !== undefined) { unbuilt(`another answer refused: ${reasonOf(made.refusal.message)}`); continue; }
      if (made.plan.blocked.length > 0) { unbuilt(`blocked: ${reasonOf(made.plan.blocked[0].detail)}`); continue; }
      if (!made.plan.runnable) { unbuilt("other questions stay open"); continue; }
      calls.length = 0;
      const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
      const bodies = run.status === "needs_confirmation" ? writeRows(run).map((write) => write.body) : calls.filter((call) => call.id === id && call.body !== undefined).map((call) => call.body.startsWith("<") ? call.body : JSON.parse(call.body));
      if (!bodies.some((body) => body !== undefined && body !== null)) { unbuilt(`run: ${run.error?.code ?? run.status}`); continue; }
      const missing = [...given.filter(([member, value]) => !bodies.some((body) => sentIn(body, member, value, offer.list !== undefined))), ...identities ? sentIdentities(bodies, { ...offer, sends }) : []];
      if (missing.length > 0) { lost.push(`${label}: ${JSON.stringify(missing)} is not in ${JSON.stringify(bodies)}`.slice(0, 700)); continue; }
      seen.identities += identities ? 1 : 0;
      seen.in_body += 1;
    }
  }
  t.diagnostic(JSON.stringify(seen));
  t.diagnostic(`${seen.outside_body} accepted answers are not compared with a body: they go in the path, query or a header, or choose a branch that no member names. The others were compared with the body, or are counted here by the reason they reach none, each named in support/offered-unsent.json`);
  for (const [reason, labels] of Object.entries(unsent)) t.diagnostic(`reaches no body, ${reason}: ${labels.length}`);
  assert.deepEqual(refused, []);
  assert.deepEqual(lost, []);
  assert.deepEqual(unsent, expected, "an answer that reached a body no longer does, or one that did not now does: check each difference, then record it in support/offered-unsent.json");
  assert.ok(seen.identities >= 480, JSON.stringify(seen));
  assert.ok(seen.offered >= 9500 && seen.beside_list >= 170 && seen.in_body >= 2200, JSON.stringify(seen));
});
