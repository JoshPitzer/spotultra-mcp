import { addressParts, isLoaded, pattern, requestMember, shared, type OperationCorpus } from "@spotultra/server-core";
import { sharedConfig } from "../shared/config.js";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { operationsConfig } from "./config.js";
import type { Columns, ConfiguredOperation, Operations } from "./table.js";
import { exact, word } from "./validation.js";

const schema = operationsConfig.scheduleSchema;
const types = shared.contract.member_types;
const slots = { ...operationsConfig.arguments, ...schema.fields };

function invalid(): never {
  refuse(errors.schedule_policy_invalid);
}

function route(raw: unknown, operations: Operations, read: Columns, write: Columns) {
  if (!exact(raw, schema.route) || !word(raw.kind) || !word(raw.read) || !word(raw.write) ||
      !read?.personal || !write?.personal || operations[raw.read as keyof Operations] !== read ||
      operations[raw.write as keyof Operations] !== write) invalid();
  return Object.freeze({ kind: raw.kind, read, write });
}

function responseName(operation: ConfiguredOperation, slot: string): string {
  const target = operation.slots[slot];
  if (!target) invalid();
  const { section, path } = addressParts(target);
  const [wrapper, name, ...extra] = path.split(shared.addresses.member_separator);
  if (section !== shared.addresses.locations.body || !word(wrapper) || !word(name) || extra.length) invalid();
  return name;
}

function pair(corpus: OperationCorpus, checked: CheckedOperations, read: ConfiguredOperation, write: ConfiguredOperation,
  model: ConfiguredOperation, scheduled: boolean, notify: string) {
  const current = checked.resolved.get(read.id);
  const update = checked.resolved.get(write.id);
  const dataset = checked.resolved.get(model.id)?.contract;
  const source = corpus.sources.operation(write.id);
  if (!current || !update || !dataset || !isLoaded(source) || current.contract.method !== shared.http.methods.get ||
      update.contract.method !== shared.http.methods.patch || current.contract.path !== update.contract.path ||
      !current.contract.path.startsWith(dataset.path + shared.paths.separator) ||
      [current.contract, update.contract].some(c => c.plane !== dataset.plane || c.host !== dataset.host) ||
      current.contract.responseVariants.length !== 1) invalid();
  const rows = current.contract.responseVariants[0]?.root?.members;
  const member = (slot: string, type: string) => {
    const name = responseName(write, slot);
    const target = addressParts(write.slots[slot]!).path;
    const input = update.contract.body?.members?.find(m => m.name === target);
    const output = rows?.find(m => m.name === name);
    if (!input || !output || input.type !== type || output.type !== type ||
        (type === types.array && (input.items?.type !== types.string || output.items?.type !== types.string))) invalid();
    return { name, input, output };
  };
  const choices = (input?: number, output?: number): readonly string[] => {
    const request = input === undefined ? undefined : update.enums.get(input);
    if (!request?.closed) invalid();
    const values = request.choices.values;
    const returned = output === undefined ? undefined : current.enums.get(output)?.choices.values;
    if (!values.length || !returned || !values.every(word) || new Set(values).size !== values.length ||
        !values.every(value => returned.includes(value))) invalid();
    return values;
  };
  const days = member(slots.days, types.array);
  const times = member(slots.times, types.array);
  const timezone = member(slots.timezone, types.string);
  const form = (slot: string) => source.document.members.find(m => m.member === requestMember(write.slots[slot]!))?.form?.named;
  const clock = times.input.items?.pattern;
  if (clock === undefined || form(slots.timezone) !== schema.timezone_form) invalid();
  const base = { days: days.name, times: times.name, timezone: timezone.name };
  const weekdays = choices(days.input.items?.enum_ref, days.output.items?.enum_ref);
  if (!scheduled) {
    if (Object.hasOwn(write.slots, slots.enabled) || Object.hasOwn(write.slots, slots.notify)) invalid();
    return { weekdays, clock, members: { ...base, enabled: undefined, notify: undefined } };
  }
  const enabled = member(slots.enabled, types.boolean);
  const notification = member(slots.notify, types.string);
  if (!choices(notification.input.enum_ref, notification.output.enum_ref).includes(notify)) invalid();
  return { weekdays, clock, members: { ...base, enabled: enabled.name, notify: notification.name } };
}

export async function loadSchedulePolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  let raw: unknown;
  try { raw = JSON.parse(await corpus.catalog.readText(shared.corpus.cli_schedules, shared.limits.contract_max_bytes)); }
  catch { invalid(); }
  if (!exact(raw, schema.root) || !exact(raw.defaults, schema.defaults)) invalid();
  const { time, days, enabled, notify } = raw.defaults;
  if (typeof time !== "string" || !Array.isArray(days) || !days.length ||
      !days.every(word) || new Set(days).size !== days.length || enabled !== true || !word(notify)) invalid();
  const ops = checked.operations;
  const refreshable = route(raw.refreshable, ops, ops.read_schedule, ops.set_schedule);
  const not_refreshable = route(raw.not_refreshable, ops, ops.read_directquery_schedule, ops.set_directquery_schedule);
  if (refreshable.kind === not_refreshable.kind || !ops.read_model.personal) invalid();
  const standard = pair(corpus, checked, refreshable.read.workspace, refreshable.write.workspace, ops.read_model.workspace, true, notify);
  const { weekdays, members } = standard;
  const clock = pattern({ source: standard.clock, flags: schema.time_flags });
  const supported = sharedConfig.tools.find(tool => tool.key === schema.tool)?.input_schema.properties.days?.items.enum;
  if (!clock.test(time) || !supported || supported.length !== weekdays.length || !supported.every(day => weekdays.includes(day)) ||
      !word(members.enabled) || !word(members.notify) || !days.every(day => weekdays.includes(day))) invalid();
  for (const [choice, scheduled] of [[refreshable, true], [not_refreshable, false]] as const) {
    for (const personal of [false, true]) {
      if (!personal && scheduled) continue;
      const read = personal ? choice.read.personal : choice.read.workspace;
      const write = personal ? choice.write.personal : choice.write.workspace;
      const variant = pair(corpus, checked, read!, write!, personal ? ops.read_model.personal : ops.read_model.workspace, scheduled, notify);
      if (variant.clock !== standard.clock || variant.weekdays.length !== weekdays.length || variant.weekdays.some(day => !weekdays.includes(day)) ||
          Object.entries(variant.members).some(([key, value]) => value !== undefined && members[key as keyof typeof members] !== value)) invalid();
    }
  }
  return Object.freeze({
    defaults: Object.freeze({ time, days: Object.freeze(days), enabled, notify }),
    days: Object.freeze([...weekdays]), members: Object.freeze({ ...members, enabled: members.enabled, notify: members.notify }),
    validTime: (value: string) => clock.test(value),
    refreshable, not_refreshable,
    byKind: (kind: string) => kind === refreshable.kind ? refreshable : kind === not_refreshable.kind ? not_refreshable : undefined,
  });
}

export type SchedulePolicy = Awaited<ReturnType<typeof loadSchedulePolicy>>;
