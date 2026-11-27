import { KEYS, catalogConfig, contractsConfig, credentialAccepted, discriminatorApplies, enclosingPaths, executionConfig, executorSettings, holdsPlaceholder, isLoaded, isObject, isUnder, loadOperationContractJson, memberWithin, membersOutsideScope, pattern, requestAddress, requestsConfig, secretGiven, secretInputs, shared, slotKeyOf, sourcesConfig, validateValue, type DiscriminatorDefinition, type HandOver, type JobState, type JsonValue, type KinLayer, type OperationCatalog, type OperationExecutor, type RequestViolation, type ResolvedDescriptor, type ScopeLookup, type SensitiveInputBindings, type ValueSourceLayer } from "@spotultra/server-core";
import { mapAllowedValue, parentReaders, type ChoiceScope, type DeclaredScope, type Fitted, type ParentReaders, type PlanningCorpus, type PlanningForm, type ValueViolation } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { compositionConfig } from "./config.js";

const fits = planningConfig.formats.fits.map((entry) => ({ ...entry, holds: pattern(entry.holds), lossless: pattern(entry.lossless) }));

const accepts: readonly string[] = [contractsConfig.grammar.lifecycle_kinds.accepted_untrackable];
const byteFormats: readonly string[] = executionConfig.files.base64.formats;
const placeholderSegment = pattern(compositionConfig.formats.location.placeholder);
const { segment_start: segmentStart, segment_end: segmentEnd, segment_flags: segmentFlags, captured, segment_parts: segmentParts, escape_with: escapeWith } = compositionConfig.formats.location;
const escaped = pattern(compositionConfig.formats.location.escaped);
const credentialModes = contractsConfig.grammar.credential_modes;
const executorNames = executionConfig.arguments;

interface FormSlot {
  readonly key?: unknown;
  readonly server_owned?: unknown;
  readonly required?: unknown;
  readonly descriptor?: ResolvedDescriptor;
  readonly instruction?: unknown;
}

function described(descriptor: ResolvedDescriptor | undefined, path: readonly string[]): ResolvedDescriptor | undefined {
  let current = descriptor;
  for (const segment of path) {
    const marker = sourcesConfig.addresses.array_marker;
    if (segment === marker) { current = current?.items; continue; }
    const many = segment.endsWith(marker);
    const found = current?.members?.find((member) => member.name === (many ? segment.slice(0, -marker.length) : segment));
    current = many ? found?.items : found;
    if (current === undefined) return undefined;
  }
  return current;
}

function flattenedLeaf(descriptor: ResolvedDescriptor | undefined, path: readonly string[]): ResolvedDescriptor | undefined {
  let current = descriptor;
  let index = 0;
  while (index < path.length) {
    if (path[index] === sourcesConfig.addresses.array_marker) { current = current?.items; index += 1; continue; }
    let next: ResolvedDescriptor | undefined;
    for (let end = path.length; end > index && next === undefined; end -= 1) {
      const name = path.slice(index, end).join(sourcesConfig.addresses.member_separator);
      next = current?.members?.find((member) => member.name === name);
      if (next !== undefined) index = end;
    }
    if (next === undefined) return undefined;
    current = next;
  }
  return current;
}

function leafOf(descriptor: ResolvedDescriptor | undefined, path: readonly string[]): ResolvedDescriptor | undefined {
  return described(descriptor, path) ?? flattenedLeaf(descriptor, path);
}

function expected(descriptor: ResolvedDescriptor, violation: RequestViolation): string | undefined {
  const bounds: Readonly<Record<string, unknown>> = descriptor as unknown as Readonly<Record<string, unknown>>;
  if (violation.bound !== undefined) return bounds[violation.bound] === undefined ? undefined : String(bounds[violation.bound]);
  if (descriptor.permitted_values !== undefined && violation.code === requestsConfig.violations.codes.value_not_permitted) return descriptor.permitted_values.map(String).join(planningConfig.texts.list_separator);
  if (violation.code === requestsConfig.violations.codes.credential_refused) return requestsConfig.credentials.refused;
  return violation.code === requestsConfig.violations.codes.wrong_type ? descriptor.type : undefined;
}

function bodyAddress(path: string): string {
  return planningConfig.refs.body_section + sourcesConfig.addresses.separator + path;
}

function choiceScopes(definitions: readonly DiscriminatorDefinition[]): Pick<PlanningForm, "scopeDepth" | "scope" | "declaredScope"> {
  const scoped = (member: string): DiscriminatorDefinition | undefined => definitions.find((definition) => definition.scope !== undefined && bodyAddress(definition.path) === member);
  const scopeDepth = (member: string): number => { const definition = scoped(member); return definition === undefined ? 0 : enclosingPaths(definitions, definition).length; };
  const declaredScope = (member: string): DeclaredScope | undefined => { const scope = scoped(member)?.scope; return scope === undefined ? undefined : { member: bodyAddress(scope.path), values: scope.values }; };
  const scope = (member: string, read: (member: string) => JsonValue | undefined): ChoiceScope | undefined => {
    const definition = scoped(member);
    if (definition === undefined) return undefined;
    const known = (path: string): ScopeLookup => {
      const given = read(bodyAddress(path));
      const values = definitions.find((entry) => entry.path === path)?.branches.map((branch) => branch.value) ?? [];
      const value = given === undefined ? undefined : mapAllowedValue(given, values);
      return value === undefined ? { present: false, value } : { present: true, value };
    };
    if (discriminatorApplies(definitions, definition, known)) return { state: "applies" };
    if (enclosingPaths(definitions, definition).some((path) => !known(path).present)) return { state: "undecided" };
    return { state: "outside", outside: membersOutsideScope(definitions, definition, known).map(bodyAddress) };
  };
  return { scopeDepth, scope, declaredScope };
}

export function createPlanningCorpus(catalog: OperationCatalog, executor: OperationExecutor, layer: ValueSourceLayer, kin: KinLayer, lookupEnabled: (operation: string) => Promise<boolean>, bindings?: SensitiveInputBindings): PlanningCorpus {
  const forms = new Map<string, Promise<PlanningForm>>();
  const declared = new Map<string, Result[]>();
  const enums = new Map<number, Promise<readonly JsonValue[]>>();
  async function readForm(id: string): Promise<PlanningForm> {
    const entry = catalog.entry(id);
    const reply = await executor.form({ [executorNames.plane]: entry.provider, [executorNames.id]: entry.reference_id });
    const document: unknown = JSON.parse(reply.text);
    const contract = reply.outcome === "refused" ? undefined : loadOperationContractJson(await catalog.readText(entry.contract_path, shared.limits.contract_max_bytes), executorSettings.contract);
    if (contract !== undefined) declareResults(id, contract);
    const discriminators = contract?.requestDiscriminators ?? [];
    const slots = isObject(document) && Array.isArray(document.slots) ? document.slots as readonly FormSlot[] : [];
    const keys = (owned: boolean) => new Set(slots.filter((slot) => typeof slot.key === "string" && (slot.server_owned === true) === owned).map((slot) => slot.key as string));
    const open = keys(false);
    const credentialValueAccepted = (descriptor: ResolvedDescriptor, value: unknown): boolean => {
      const input = descriptor.credential_input;
      if (input === undefined) return true;
      if (input.sql_token !== undefined && value === input.sql_token.marker) return true;
      return input.mode === credentialModes.opaque_binding && credentialAccepted(value, input.max_decoded_bytes, bindings);
    };
    const violations = (member: string, value: JsonValue): readonly ValueViolation[] => {
      const found = contractViolations(member, value);
      if (!holdsPlaceholder(value) || found.some((violation) => violation.code === requestsConfig.violations.codes.credential_refused)) return found;
      return [{ code: requestsConfig.violations.codes.sql_token_placeholder, expected: requestsConfig.sql_token.placeholder_refused, withheld: true }];
    };
    const contractViolations = (member: string, value: JsonValue): readonly ValueViolation[] => {
      const key = slotKeyOf(member, open);
      const slot = key === undefined ? undefined : slots.find((candidate) => candidate.key === key);
      const within = key === undefined ? [] : memberWithin(key, member);
      const inList = within.some((segment) => segment.includes(sourcesConfig.addresses.array_marker));
      const leaf = key === undefined ? undefined : leafOf(slot?.descriptor, within);
      if (inList && leaf?.credential_input !== undefined) {
        const given = Array.isArray(value) ? value : [value];
        const reason = leaf.credential_input.mode === credentialModes.sql_token ? requestsConfig.sql_token.refused : requestsConfig.credentials.refused;
        return given.some((entry) => entry !== null && !credentialValueAccepted(leaf, entry)) ? [{ code: requestsConfig.violations.codes.credential_refused, expected: reason }] : [];
      }
      const descriptor = key === undefined || inList ? undefined : described(slot?.descriptor, within);
      if (key === undefined || descriptor === undefined) return [];
      const found: RequestViolation[] = [];
      validateValue(value, descriptor, key, member, found, executorSettings.limits.requests);
      if (!found.length && descriptor.credential_input !== undefined && !credentialValueAccepted(descriptor, value)) found.push({ key, path: member, code: requestsConfig.violations.codes.credential_refused });
      return found.map((violation) => { const stated = expected(descriptor, violation); return { code: violation.code, ...(violation.bound === undefined ? {} : { bound: violation.bound }), ...(stated === undefined ? {} : { expected: stated }) }; });
    };
    const section = Object.entries(sourcesConfig.addresses.request_sections);
    const member = (key: string): string => { const at = key.indexOf(sourcesConfig.addresses.separator); const name = section.find(([, location]) => location === key.slice(0, at))?.[0] ?? key.slice(0, at); return name + key.slice(at); };
    const wrappers = isObject(document) && Array.isArray(document.required_wrappers) ? document.required_wrappers as readonly { readonly path?: unknown; readonly when?: unknown }[] : [];
    const groups = [
      ...slots.filter((slot) => typeof slot.key === "string" && slot.required === true && slot.server_owned !== true).map((slot) => ({ address: member(slot.key as string), always: true })),
      ...wrappers.filter((wrapper) => typeof wrapper.path === "string").map((wrapper) => ({ address: member(planningConfig.refs.body_section + sourcesConfig.addresses.separator + String(wrapper.path)), always: wrapper.when === contractsConfig.grammar.required_wrapper_when.always })),
    ];
    const longText = (name: string): boolean => {
      const key = slotKeyOf(name, open);
      const descriptor = key === undefined ? undefined : described(slots.find((candidate) => candidate.key === key)?.descriptor, memberWithin(key, name));
      const bounds = descriptor as unknown as Readonly<Record<string, unknown>> | undefined;
      return descriptor !== undefined && descriptor.type === shared.contract.member_types.string && descriptor.permitted_values === undefined && compositionConfig.content.long_text.without.every((bound) => bounds?.[bound] === undefined);
    };
    const fileBytes = (name: string): boolean => {
      const key = slotKeyOf(name, open);
      const descriptor = key === undefined ? undefined : described(slots.find((candidate) => candidate.key === key)?.descriptor, memberWithin(key, name));
      return descriptor?.format !== undefined && byteFormats.includes(descriptor.format) && descriptor.credential_input === undefined && descriptor.input_transport === undefined;
    };
    const fit = (name: string, value: JsonValue): Fitted => {
      const key = slotKeyOf(name, open);
      const descriptor = key === undefined ? undefined : described(slots.find((candidate) => candidate.key === key)?.descriptor, memberWithin(key, name));
      const format = descriptor?.format ?? descriptor?.items?.format;
      const rule = typeof value === "string" ? fits.find((entry) => entry.to === format && entry.holds.test(value)) : undefined;
      if (rule === undefined || typeof value !== "string") return { value };
      return rule.lossless.test(value) ? { value: value.replace(rule.lossless, rule.take), read: value, from: rule.from, to: rule.to } : { value, from: rule.from, to: rule.to, misfit: true };
    };
    const variants = isObject(document) && Array.isArray(document.response_variants) ? document.response_variants as readonly { readonly lifecycle?: { readonly kind?: unknown } }[] : [];
    const accepted_only = isObject(document) && document.effect === catalogConfig.effects.write && variants.length > 0 && variants.every((variant) => accepts.includes(String(variant.lifecycle?.kind)));
    const credentialInput = (name: string): ResolvedDescriptor["credential_input"] => {
      const key = slotKeyOf(name, open);
      return key === undefined ? undefined : leafOf(slots.find((candidate) => candidate.key === key)?.descriptor, memberWithin(key, name))?.credential_input;
    };
    const credential = (name: string): string | undefined => { const input = credentialInput(name); return input === undefined ? undefined : input.accepts ?? input.sql_token?.says; };
    const sqlToken = (name: string): { readonly marker: string; readonly says: string; readonly sets?: readonly { readonly member: string; readonly value: JsonValue }[]; readonly absent?: readonly string[]; readonly present?: readonly string[] } | undefined => credentialInput(name)?.sql_token;
    const credentialInstruction = (name: string): string | undefined => credentialInput(name)?.instruction;
    const instruction = (name: string): string | undefined => {
      const key = slotKeyOf(name, open);
      const slot = key === undefined ? undefined : slots.find((candidate) => candidate.key === key);
      return key !== undefined && memberWithin(key, name).length === 0 && typeof slot?.instruction === "string" ? slot.instruction : undefined;
    };
    const standFor = (descriptor: ResolvedDescriptor | undefined): JsonValue | undefined => {
      const { formats, text } = compositionConfig.stand_ins;
      const types = shared.contract.member_types;
      const bounds = descriptor as unknown as Readonly<Record<string, unknown>> | undefined;
      if (descriptor === undefined) return undefined;
      if (descriptor.permitted_values?.length) return descriptor.permitted_values[0] as JsonValue;
      if (descriptor.type === types.boolean) return false;
      if (descriptor.type === types.integer || descriptor.type === types.number) return typeof bounds?.minimum === "number" ? bounds.minimum : 0;
      if (descriptor.type === types.array) { const item = standFor(descriptor.items); return item === undefined ? undefined : [item]; }
      if (descriptor.type !== types.string) return undefined;
      const known: Readonly<Record<string, string>> = formats;
      const length = typeof bounds?.min_length === "number" ? bounds.min_length : 0;
      return descriptor.format !== undefined && Object.hasOwn(known, descriptor.format) ? known[descriptor.format]! : text.padEnd(length, text);
    };
    const standIn = (name: string): JsonValue | undefined => {
      const key = slotKeyOf(name, open);
      return key === undefined ? undefined : standFor(described(slots.find((candidate) => candidate.key === key)?.descriptor, memberWithin(key, name)));
    };
    const secret = (name: string, value: JsonValue): boolean => {
      const at = requestAddress(name);
      return contract !== undefined && at !== undefined && secretGiven(contract, { [at.location + sourcesConfig.addresses.separator + at.path]: value }) !== undefined;
    };
    const secrets = contract === undefined ? [] : secretInputs(contract);
    const secretInput = (name: string): string | undefined => {
      const at = requestAddress(name);
      return at === undefined ? undefined : secrets.find((entry) => isUnder(at.location + sourcesConfig.addresses.separator + at.path, entry.key))?.when;
    };
    const selectable = isObject(document) && Array.isArray(document.selectable_response_paths) ? document.selectable_response_paths.filter((path): path is string => typeof path === "string") : [];
    return Object.freeze({ slot_keys: open, server_keys: keys(true), required_groups: groups, violations, secret, secretInput, longText, fileBytes, fit, accepted_only, selectable, standIn, credential, credentialInstruction, instruction, sqlToken, ...choiceScopes(discriminators) });
  }
  async function readEnum(ref: number): Promise<readonly JsonValue[]> {
    const path = [shared.corpus.enum_directory, String(ref), shared.corpus.enum_document].join(shared.paths.separator);
    const document: unknown = JSON.parse(await catalog.readText(path, executorSettings.limits.enum_max_bytes));
    const values = isObject(document) ? document[shared.corpus.enum_members.values] : undefined;
    return Array.isArray(values) ? Object.freeze([...values]) : [];
  }
  type Result = { state_operation: string; result_operation: string; result_context: JobState["context"]; evidence: string };
  function declareResults(id: string, contract: ReturnType<typeof loadOperationContractJson>): void {
    const sections = Object.entries(sourcesConfig.addresses.request_sections);
    const toSource = (address: string): string => {
      const at = address.indexOf(sourcesConfig.addresses.separator);
      const location = address.slice(0, at);
      const rest = address.slice(at);
      if (location === compositionConfig.results.body_location) return sourcesConfig.addresses.response_section + rest;
      if (location === compositionConfig.results.header_location) return sourcesConfig.addresses.header_section + rest;
      return (sections.find(([, value]) => value === location)?.[0] ?? location) + rest;
    };
    const reference = (plane: string, spotultraId: string): string => [Object.entries(executorSettings.providers).find(([, provider]) => provider.plane === plane)?.[0] ?? plane, spotultraId].join(shared.paths.separator);
    const found: Result[] = [];
    for (const variant of contract.responseVariants) {
      const lifecycle = variant.lifecycle;
      const read = "read" in lifecycle && lifecycle.reads === undefined ? lifecycle.read : undefined;
      const result = read?.result;
      if (read === undefined || result === undefined) continue;
      const context = result.bindings.flatMap((binding) => {
        const source = read.bindings.find((entry) => entry.to === binding.from);
        return source === undefined ? [] : [{ [KEYS.input]: toSource(binding.to), [KEYS.from_producer]: toSource(source.from) }];
      });
      found.push({ state_operation: reference(read.plane, read.spotultraId), result_operation: reference(result.plane, result.spotultraId), result_context: context as unknown as JobState["context"], evidence: compositionConfig.results.evidence });
    }
    if (found.length) declared.set(id, found);
  }
  let index: Map<string, Result[]> | undefined;
  function results(producer: string) {
    const own = declared.get(producer);
    if (own !== undefined) return own;
    if (index === undefined) {
      const built = new Map<string, Result[]>();
      const add = (operation: string, state: JobState | undefined): void => {
        const result = state?.[KEYS.result];
        if (state === undefined || result === undefined) return;
        const list = built.get(operation) ?? [];
        if (!list.some((entry) => entry.result_operation === result[KEYS.operation])) list.push({ state_operation: state[KEYS.operation], result_operation: result[KEYS.operation], result_context: result[KEYS.context], evidence: result[KEYS.evidence] });
        built.set(operation, list);
      };
      for (const entry of catalog.list()) {
        const loaded = layer.operation(entry.id);
        if (!isLoaded(loaded)) continue;
        for (const member of loaded.document[KEYS.members]) {
          const source = member[KEYS.source] as { readonly produced_by?: string; readonly state?: JobState; readonly handed_over_by?: readonly HandOver[] } | undefined;
          const producer = source?.[KEYS.produced_by];
          if (source !== undefined && producer !== undefined) add(producer, source[KEYS.state]);
          for (const handOver of source?.[KEYS.handed_over_by] ?? []) add(handOver[KEYS.operation], handOver[KEYS.state]);
        }
      }
      index = built;
    }
    return index.get(producer) ?? [];
  }
  let readerIndex: ParentReaders | undefined;
  function readers(source: { readonly operation: string; readonly records: string }) {
    readerIndex ??= parentReaders(catalog.list().map((entry) => ({ id: entry.id, path: entry.path, method: entry.method, effect: entry.effect, retired: entry.retired })), (id) => layer.operation(id));
    return readerIndex.readers(source);
  }
  return Object.freeze({
    layer,
    kin,
    results,
    readers,
    lookupEnabled,
    operation(id: string) {
      const entry = catalog.list().find((candidate) => candidate.id === id);
      return entry === undefined ? undefined : {
        id: entry.id, plane: entry.provider, reference_id: entry.reference_id, path: entry.path, name: entry.operation, summary: entry.summary, effect: entry.effect, contract_sha256: entry.contract_sha256,
        ...(entry.retired === undefined ? {} : { retired: entry.retired.message }),
      };
    },
    valueSource: (id: string) => layer.operation(id),
    readOnPath(id: string) {
      const written = catalog.list().find((candidate) => candidate.id === id);
      const read = written === undefined ? undefined : catalog.list().find((candidate) => candidate.id !== id && candidate.retired === undefined && candidate.effect === catalogConfig.effects.read && candidate.method === shared.http.methods.get && candidate.host === written.host && candidate.path === written.path);
      return read === undefined ? undefined : this.operation(read.id);
    },
    readAt(location: string) {
      let target: URL;
      try { target = new URL(location, compositionConfig.formats.location.base); } catch { return undefined; }
      const actual = target.pathname.split(shared.paths.separator).filter((segment) => segment.length > 0).map((segment) => decodeURIComponent(segment));
      let best: { entry: ReturnType<OperationCatalog["list"]>[number]; values: Record<string, string>; literals: number } | undefined;
      for (const entry of catalog.list()) {
        if (entry.retired !== undefined || entry.effect !== catalogConfig.effects.read || entry.method !== shared.http.methods.get || entry.host.toLowerCase() !== target.host.toLowerCase()) continue;
        const template = entry.path.split(shared.paths.separator).filter((segment) => segment.length > 0);
        if (template.length !== actual.length) continue;
        const values: Record<string, string> = {};
        let literals = 0;
        const fits = template.every((segment, index) => {
          const names = [...segment.matchAll(placeholderSegment)].map((found) => found[1]!);
          if (names.length === 0) { literals += 1; return segment.toLowerCase() === actual[index]!.toLowerCase(); }
          const shape = new RegExp(segmentStart + segment.split(placeholderSegment).filter((_, at) => at % segmentParts === 0).map((literal) => literal.replace(escaped, escapeWith)).join(captured) + segmentEnd, segmentFlags);
          const found = shape.exec(actual[index]!);
          if (found === null) return false;
          names.forEach((name, at) => { values[name] = found[at + 1]!; });
          return true;
        });
        if (fits && (best === undefined || literals > best.literals)) best = { entry, values, literals };
      }
      const operation = best === undefined ? undefined : this.operation(best.entry.id);
      return best === undefined || operation === undefined ? undefined : { operation, values: best.values };
    },
    enumValues(ref: number) {
      if (!enums.has(ref)) enums.set(ref, readEnum(ref));
      return enums.get(ref)!;
    },
    form(id: string) {
      if (!forms.has(id)) forms.set(id, readForm(id));
      return forms.get(id)!;
    },
  });
}
