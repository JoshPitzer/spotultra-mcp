import { createHash } from "node:crypto";
import { guid, sample } from "./builders.mjs";
import { listed } from "./driver.mjs";
import { contractOf } from "./generate.mjs";
import { optionalEntries } from "./plan-groups.mjs";
import { answerBody } from "./service.mjs";

const memberOf = (ref) => ref.slice(ref.indexOf("/") + 1).replace(/^(?:choice|required):/u, "");

export function stubRecords(source) {
  if (source?.records === undefined) return [];
  const body = answerBody(contractOf(source.operation), 200);
  const short = (member) => member.slice(source.records.length + 1);
  const at = (record, member) => everyAt(record, member).flat(9)[0];
  return everyAt(body, source.records.slice("response:".length)).filter((record) => record !== undefined).map((record) => ({ identity: at(record, short(source.identity)), at: (member) => at(record, member) }));
}

function answersIn(form, entry, member, beside, { source } = {}) {
  if (entry.branch !== undefined) return entry.branch.map((branch) => ({ answer: { branch: branch.name ?? branch.value } }));
  if (entry.id !== undefined) {
    const records = stubRecords(source);
    const known = records.map(({ identity }) => identity).filter((identity) => identity !== undefined);
    const id = typeof known[0] === "string" ? known[0] : guid(1);
    return [
      { answer: entry.each === true || member.includes("[]") && entry.set === undefined ? { each: [{ id }] } : { id }, sends: [id] },
      ...(entry.set === undefined ? [] : [{ answer: { set: "all" }, sends: known }]),
      ...(entry.match?.length ? [{ answer: { match: { [entry.match[0]]: String(records[0]?.at(entry.match[0]) ?? "Sales") } }, sends: [id] }] : []),
      ...(entry.from_record ?? []).filter(({ set }) => set !== entry.ref).map(({ set, members }) => ({ answer: { from_record: { set, member: members[0] } }, copies: members[0] })),
    ];
  }
  const found = listed(form, member);
  const whole = (value) => beside ? value : found.nest(value);
  const files = entry.file === undefined || member.includes("[]") ? [] : [{ answer: { file: "sent.txt" } }];
  if (entry.values?.length) return [{ answer: { value: whole(found.array ? [entry.values[0]] : entry.values[0]) } }];
  return found === undefined || entry.values !== undefined ? files : [...files, { answer: { value: whole(entry.accepts === undefined ? sample(found.descriptor, member.split(".").at(-1)) : guid(5)) } }];
}

export function answersOffered(plan, form, described) {
  const asked = plan.questions.filter((question) => question.answer_forms.one_of === undefined).map((question) => ({ ref: question.ref, ...question.answer_forms }));
  const optional = optionalEntries(plan).map((entry) => entry.branches === undefined ? entry : { ...entry, branch: entry.branches.map((value) => ({ value })) });
  const known = new Set([...asked, ...optional].map((entry) => entry.ref));
  const members = [...asked, ...optional].flatMap((entry) => (entry.members ?? (entry.branch ?? []).flatMap((branch) => branch.members ?? [])).map((member) => ({ ref: entry.ref.slice(0, entry.ref.indexOf("/") + 1) + member, choice: entry.ref })))
    .filter((entry, index, all) => !known.has(entry.ref) && all.findIndex((other) => other.ref === entry.ref) === index)
    .map((entry) => ({ ...entry, ...(described.get(memberOf(entry.ref))?.kind === "identity" ? { id: true } : {}) }));
  return [...asked, ...optional, ...members].flatMap((entry) => {
    const member = memberOf(entry.ref);
    const list = plan.written_lists.find((candidate) => member.startsWith(`${memberOf(candidate.ref)}[]`));
    const answers = answersIn(form, entry, member, list !== undefined, described.get(member));
    return (answers.length ? answers : [{}]).map((answer) => ({ ref: entry.ref, member, ...answer, list, credential: entry.credential !== undefined }));
  });
}

export function holds(sent, given) {
  if (Array.isArray(given)) return Array.isArray(sent) && sent.length === given.length && given.every((entry, index) => holds(sent[index], entry));
  if (given !== null && typeof given === "object") return sent !== null && typeof sent === "object" && Object.entries(given).every(([key, value]) => holds(sent[key], value));
  return sent === given || typeof given === "string" && (sent?.data ?? given) === given && (sent?.data !== undefined || sent?.sha256 === createHash("sha256").update(given).digest("hex"));
}

export function everyAt(value, path) {
  return path.split(/\.|(?=\[\])/u).reduce((held, key) => key === "[]" ? held.flatMap((entry) => entry ?? []) : held.map((entry) => entry?.[key]), [value]);
}
