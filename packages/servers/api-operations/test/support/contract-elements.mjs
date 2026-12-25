import { contractOf, valueSourceOf } from "./generate.mjs";
import { readCorpusJson } from "./corpus.mjs";

const bodyPrefix = "body:";

function visit(body, members, prefix, collect) {
  for (const member of members) {
    const path = prefix + member.name;
    const parent = member.name.includes(".") ? path.slice(0, path.lastIndexOf(".")) : undefined;
    const wrapped = (body.required_wrappers ?? []).some((wrapper) => wrapper.path === path);
    const branches = (body.discriminators ?? []).flatMap((entry) => entry.branches.filter((branch) => branch.required.includes(path)).map((branch) => ({ selector: entry.path, all: entry.branches.length, value: String(branch.value) })));
    const [first] = branches;
    const always = member.required === true || first !== undefined && branches.length === first.all;
    if (member.items?.members !== undefined) {
      if (!always) collect.parts.add(`${path}[]`);
      visit(body, member.items.members, `${path}[].`, collect);
      continue;
    }
    if (member.members !== undefined) {
      if (!always) collect.parts.add(path);
      visit(body, member.members, `${path}.`, collect);
      continue;
    }
    collect.leaves.set(path, member);
    if (always) { if (member.required !== true) collect.follows.set(path, first.selector); continue; }
    if (wrapped && parent !== undefined) { collect.parts.add(parent); collect.inPart.add(path); continue; }
    if (first !== undefined) for (const { selector, value } of branches) collect.byValue.push({ selector, value, path });
    else collect.optional.add(path);
  }
}

function memberAt(members, path) {
  const exact = members.find((member) => member.name === path);
  if (exact !== undefined) return exact;
  const holder = members.find((member) => member.members !== undefined && path.startsWith(`${member.name}.`));
  return memberAt(holder.members, path.slice(holder.name.length + 1));
}

export function elementRules(id, list) {
  const { body } = contractOf(id);
  let members = body.members;
  let prefix = "";
  for (const segment of list.slice(bodyPrefix.length).split("[].")) {
    members = memberAt(members, segment).items.members;
    prefix += `${segment}[].`;
  }
  const collect = { leaves: new Map(), parts: new Set(), inPart: new Set(), optional: new Set(), byValue: [], follows: new Map() };
  visit(body, members, prefix, collect);
  for (const [path, selector] of collect.follows) for (const entry of collect.byValue.filter((rule) => rule.path === selector)) collect.byValue.push({ ...entry, path });
  const short = (path) => path.slice(prefix.length);
  const valued = (kept) => [...collect.leaves].flatMap(([path, member]) => {
    const source = valueSourceOf(id).members.find((entry) => entry.member === bodyPrefix + path)?.source;
    const values = member.enum_ref === undefined ? [] : acceptedValues(id, bodyPrefix + path, source);
    const holder = collect.inPart.has(path) ? path.slice(0, path.lastIndexOf(".") + 1) : path.slice(0, path.lastIndexOf("[].") + "[].".length);
    const alone = ![...collect.leaves.keys()].some((other) => other !== path && other.startsWith(holder));
    return member.type !== "array" && !collect.optional.has(path) && kept(values, alone) ? [{ member: short(path), values }] : [];
  });
  const byValue = {};
  for (const { selector, value, path } of collect.byValue) ((byValue[short(selector)] ??= {})[value] ??= new Set()).add(short(path));
  return {
    leaves: [...collect.leaves.keys()].map(short),
    optional: new Set([...collect.parts, ...collect.optional].map(short)),
    by_value: byValue,
    single: valued((values, alone) => values.length === 1 && !alone).map(({ member, values }) => ({ member, value: values[0] })),
    several: valued((values) => values.length > 1),
  };
}

function acceptedValues(id, member, source) {
  const refused = (valueSourceOf(id).service_refusals ?? []).filter((refusal) => refusal.member === member).flatMap((refusal) => refusal.values);
  const listed = source?.values ?? (source?.enum_ref === undefined ? [] : readCorpusJson("enum", String(source.enum_ref), "enum.json").values);
  return listed.filter((value) => !refused.includes(value));
}
