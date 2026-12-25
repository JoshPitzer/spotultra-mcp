export const guid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export function shortMember(records, member) {
  return member.startsWith(`${records}.`) ? member.slice(records.length + 1) : member;
}

function place(target, segments, value, decoy) {
  const [head, ...rest] = segments;
  const many = head.endsWith("[]");
  const name = many ? head.slice(0, -2) : head;
  if (rest.length === 0) {
    if (name.length === 0) return many ? [decoy, value] : value;
    target[name] = many ? [decoy, value].filter((entry) => entry !== undefined) : value;
    return target;
  }
  if (many) {
    const element = place({}, rest, value, decoy);
    target[name] = [place({}, rest, decoy, decoy), element];
    return target;
  }
  target[name] = place({}, rest, value, decoy);
  return target;
}

export function recordWith(short, value, decoy) {
  const segments = short.split(".").flatMap((part) => part === "[]" ? ["[]"] : [part]);
  const record = { id: guid(1), displayName: "Generated", name: "Generated" };
  place(record, segments, value, decoy);
  return record;
}

export function sample(descriptor, name = "value", depth = 0) {
  if (descriptor.fixedValue !== undefined) return descriptor.fixedValue;
  if (descriptor.permitted_values?.length) return descriptor.permitted_values[0];
  switch (descriptor.type) {
    case "boolean": return true;
    case "integer": case "number": return Math.max(descriptor.minimum ?? 1, 1);
    case "array": return Array.from({ length: Math.max(descriptor.min_items ?? 1, 1) }, () => descriptor.items === undefined ? "sweep" : sample(descriptor.items, name, depth + 1));
    case "object": case "dynamic_object": {
      const output = {};
      for (const member of descriptor.members ?? []) if (member.required && depth < 6) setDotted(output, member.name, sample(member, member.name, depth + 1));
      return output;
    }
    case "binary": return "c3dlZXA=";
    default: return text(descriptor, name);
  }
}

function text(descriptor, name) {
  const length = (value) => value.padEnd(descriptor.min_length ?? 0, "x").slice(0, descriptor.max_length ?? 200);
  switch (descriptor.format) {
    case "uuid": return guid(5);
    case "date": return "2026-01-15";
    case "date-time": return "2026-01-15T10:00:00Z";
    case "date-time-rfc7231": return "Thu, 15 Jan 2026 10:00:00 GMT";
    case "uri": return "https://example.com/sweep";
    case "byte": return "c3dlZXA=";
    case "email": return "sweep@example.com";
    default: {
      const plain = length(`sweep ${name}`.replace(/[^A-Za-z0-9 ]/gu, ""));
      return descriptor.pattern === undefined ? plain : [plain, plain.replaceAll(" ", ""), `${guid(5)}/${guid(6)}`, "Files/sweep", "10:00:00", "1.00:00:00", "2026-01-15T10:00:00", "?deletionid=sweep", "sweep", "10:00"].find((value) => new RegExp(descriptor.pattern, "u").test(value)) ?? plain;
    }
  }
}

export function setDotted(target, dotted, value) {
  const parts = dotted.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) current = current[part] ??= {};
  current[parts.at(-1)] = value;
}
