import { sample, setDotted } from "./builders.mjs";
import { elementRules } from "./contract-elements.mjs";
import { descriptorFor } from "./driver.mjs";

export function valueAt(value, path) {
  return path.split(/\.|(?=\[\])/u).reduce((held, key) => key === "[]" ? held?.[0] : held?.[key], value);
}

function place(element, path, value, lengthOf, above = "") {
  const cut = path.indexOf("[].");
  if (cut < 0) { setDotted(element, path, value); return; }
  const inner = path.slice(0, cut);
  if (valueAt(element, inner) === undefined) setDotted(element, inner, Array.from({ length: lengthOf(above + inner) }, () => ({})));
  for (const entry of valueAt(element, inner)) place(entry, path.slice(cut + 3), value, lengthOf, `${above}${inner}[].`);
}

export function encodedPlace(form, member) {
  const [list, leaf] = member.member.slice("body:".length).split("[].");
  const sibling = member.encoded.when.member.split("[].")[1];
  const top = list.split(".")[0];
  const slot = form.slots.find((candidate) => candidate.location === "body" && candidate.name === list);
  return { list, leaf, sibling, slot, outside: ({ name }) => name !== top && !name.startsWith(`${top}.`) };
}

export function listParts(id, form, list, chosen = {}) {
  const address = list.ref.slice("g1/".length);
  const rules = elementRules(id, address);
  const picked = new Map(Object.entries(rules.by_value).map(([member, values]) => [member, chosen[member] ?? Object.keys(values)[0]]));
  const kept = new Set([...picked].flatMap(([member, value]) => [...rules.by_value[member][value] ?? []]));
  const other = new Set(Object.values(rules.by_value).flatMap((values) => Object.values(values).flatMap((members) => [...members])).filter((member) => !kept.has(member)));
  const descriptorOf = (member) => descriptorFor(form, `${address}[].${member}`)?.descriptor;
  const valueOf = (member) => {
    if (Object.hasOwn(chosen, member)) return chosen[member];
    if (picked.has(member)) return picked.get(member);
    const value = sample(descriptorOf(member), member.split(".").at(-1));
    return descriptorOf(member).type === "array" && !Array.isArray(value) ? [value] : value;
  };
  const taken = list.members.filter((member) => !other.has(member) && descriptorOf(member).credential_input === undefined);
  const element = (members) => { const made = {}; for (const member of members) place(made, member, valueOf(member), (path) => descriptorOf(path)?.min_items ?? 1); return made; };
  return { address, rules, taken, element, valueOf };
}
