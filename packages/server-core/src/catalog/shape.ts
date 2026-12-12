import { contractsConfig } from "../contracts/config.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { catalogConfig } from "./config.js";
import type { CatalogEntry, InputSource } from "./types.js";
import { changeWords, folded, meaningful, namesOwnScope, spoken, words } from "./words.js";

export { meaningful } from "./words.js";

const { effects, search } = catalogConfig;
const { structured } = search;
const pathParameter = pattern(search.path_parameter);
const tenantWords = new Set(words(structured.tenant_words));
const callerPhrases = structured.caller_phrases.map(words);
const connectors = new Set(words(structured.name_connectors));
const placeholder = pattern(shared.patterns.path_placeholder);
const { exact, partial, conflict } = structured.grades;
const adminSegment = folded(structured.admin_segment);
const methodVerbs: Readonly<Record<string, { readonly collection: string; readonly item: string }>> = structured.method_verbs;

export interface Shape {
  readonly target: ReadonlySet<string>;
  readonly area: ReadonlySet<string>;
  readonly fullArea: ReadonlySet<string>;
  readonly targetMember: string | undefined;
  readonly ancestors: ReadonlySet<string>;
  readonly summary: ReadonlySet<string>;
  readonly parentMembers: ReadonlyMap<string, readonly string[]>;
  readonly effect: CatalogEntry["effect"];
  readonly nouns: ReadonlySet<string>;
  readonly parents: ReadonlySet<string>;
  readonly action: ReadonlySet<string>;
  readonly verb: string | undefined;
  readonly explicit: ReadonlySet<string>;
  readonly implied: ReadonlySet<string>;
  readonly tenant: boolean;
}

export interface Context {
  readonly listScope: string | undefined;
  readonly inputs: readonly (InputSource & { readonly area: readonly string[] })[];
}

export interface Intent {
  readonly action: readonly string[] | undefined;
  readonly resource: readonly string[] | undefined;
  readonly scope: Scope | undefined;
}

export interface Scope {
  readonly tenant: boolean;
  readonly caller: boolean;
  readonly own: boolean;
  readonly container: readonly string[];
}

const readVerbs = new Set(words(structured.read_verbs));
const collectionRead = words(structured.collection_read)[0]!;
const singleRead = words(structured.single_read)[0]!;

function literalSegment(segment: string): string {
  return segment.replace(pathParameter, search.token_joiner).trim();
}

function resourceWords(segment: string): string[] {
  return words(literalSegment(segment));
}

function hasParameter(segment: string): boolean {
  return segment.match(pathParameter) !== null;
}

function memberKey(parameter: string): string {
  return contractsConfig.keys.path_parameters + shared.addresses.location_separator + parameter;
}

function commandEnding(ending: string | undefined, verb: string | undefined, action: readonly string[]): boolean {
  if (!ending || hasParameter(ending)) return false;
  const [first] = words(ending);
  return first !== undefined && changeWords.has(first) && (first === verb || first === action[0]);
}

function unscoped(found: readonly string[]): string[] {
  return found.filter((word) => !tenantWords.has(word));
}

export function coreWords(terms: readonly string[] | undefined): readonly string[] | undefined {
  if (terms === undefined) return undefined;
  const core = unscoped(terms);
  return core.length ? core : terms;
}

function nameNouns(name: readonly string[]): string[] {
  const [, ...rest] = name;
  const qualified = rest.findIndex((word) => connectors.has(word));
  return qualified < 0 ? rest : rest.slice(0, qualified);
}

export function shapeOf(entry: CatalogEntry): Shape {
  const segments = entry.path.split(shared.paths.separator).filter(Boolean);
  const area = meaningful(entry.area) ?? [];
  const action = meaningful(entry.action) ?? [];
  const parts = entry.operation.split(structured.name_separator);
  const name = words(parts.length > 1 ? parts.slice(1).join(search.token_joiner) : entry.operation);
  const [verb] = name;
  const ending = segments.at(-1);
  const last = segments.length - 1;
  const previous = segments[last - 1];
  const command = commandEnding(ending, verb, action);
  const viaOwner = command && previous !== undefined && hasParameter(previous);
  const subject = viaOwner ? previous : ending;
  const targetParameter = subject === undefined ? undefined : [...subject.matchAll(placeholder)][0]?.[1];
  const subjectIndex = viaOwner ? last - 1 : last;
  const targetIndex = segments.findLastIndex((segment, at) => at <= subjectIndex && resourceWords(segment).length > 0);
  const target = targetIndex < 0 ? [] : resourceWords(segments[targetIndex]!);
  const parentMembers = new Map<string, readonly string[]>();
  const ancestors = new Set<string>();
  let parent: readonly string[] = [];
  for (const [at, segment] of segments.entries()) {
    if (at >= targetIndex) break;
    const literal = resourceWords(segment);
    if (literal.length) parent = literal;
    for (const word of literal) ancestors.add(word);
    for (const [, parameter] of segment.matchAll(placeholder)) {
      if (parameter !== undefined) parentMembers.set(memberKey(parameter), parent);
    }
  }
  const verbs = methodVerbs[entry.method];
  const implied = verbs === undefined || ending === undefined || command ? [] : words(hasParameter(ending) ? verbs.item : verbs.collection);
  const actionWords = unscoped(action);
  const explicit = new Set([verb, actionWords[0]].filter((word): word is string => word !== undefined));
  return {
    target: new Set(unscoped(target)),
    area: new Set(unscoped(area)),
    fullArea: new Set(area),
    summary: new Set(entry.summary ? words(entry.summary) : []),
    ancestors,
    targetMember: targetParameter === undefined ? undefined : memberKey(targetParameter),
    parentMembers,
    effect: entry.effect,
    nouns: new Set(unscoped(nameNouns(name))),
    parents: new Set([...parentMembers.values()].flat()),
    action: new Set(actionWords),
    verb,
    explicit,
    implied: new Set(implied),
    tenant: segments.some((segment) => folded(segment) === adminSegment),
  };
}

export function contextOf(inputs: readonly InputSource[], areaOf: (id: string) => ReadonlySet<string> | undefined, listScopes: readonly string[] = []): Context {
  return {
    listScope: new Set(listScopes).size === 1 ? listScopes[0] : undefined,
    inputs: inputs.map((input) => ({ ...input, area: unscoped([...areaOf(input.operation) ?? []]) })),
  };
}

function containersOf(shape: Shape, context: Context) {
  return context.inputs.flatMap((input) => {
    const parent = shape.parentMembers.get(input.member);
    return parent === undefined ? [] : [{ scope: input.scope, words: new Set([...parent, ...input.area]) }];
  });
}

export interface Grade {
  readonly direct: number;
  readonly contextual: number;
  readonly evidence: readonly string[];
}

const ungraded: Grade = { direct: 0, contextual: 0, evidence: [] };

function covers(held: ReadonlySet<string>, wanted: readonly string[], context: ReadonlySet<string>): Pick<Grade, "direct" | "contextual"> {
  if (!wanted.some((word) => held.has(word))) return ungraded;
  if (wanted.every((word) => held.has(word))) return { direct: [...held].every((word) => wanted.includes(word)) ? exact : partial, contextual: 0 };
  return { direct: 0, contextual: wanted.every((word) => context.has(word) || held.has(word)) ? partial : 0 };
}

export function resourceGrade(shape: Shape, context: Context, resource: readonly string[] | undefined): Grade {
  if (resource === undefined) return ungraded;
  const around = new Set([...shape.parents, ...containersOf(shape, context).flatMap((container) => [...container.words])]);
  const alias = context.inputs.find((input) => input.member === shape.targetMember);
  const fields: Record<string, ReadonlySet<string>> = { target: shape.target, nouns: shape.nouns };
  if (alias !== undefined) fields.identity = new Set(alias.area);
  const parentOnly = resource.every((word) => around.has(word) || shape.ancestors.has(word));
  const evidence: string[] = [];
  let direct = 0;
  let contextual = 0;
  for (const [source, held] of Object.entries(fields)) {
    if (parentOnly && !(held === shape.target && sameWords(held, resource))) continue;
    const grade = covers(held, resource, around);
    if (grade.direct || grade.contextual) evidence.push(source);
    direct = Math.max(direct, grade.direct);
    contextual = Math.max(contextual, grade.contextual);
  }
  return { direct, contextual: direct ? 0 : contextual, evidence };
}

function sameWords(held: ReadonlySet<string>, wanted: readonly string[]): boolean {
  return held.size === new Set(wanted).size && wanted.every((word) => held.has(word));
}

export function actionGrade(shape: Shape, action: readonly string[] | undefined, context?: Context): number {
  if (action === undefined) return 0;
  if (sameWords(shape.action, action) || action.length === 1 && action[0] === shape.verb) return exact;
  if (action.every((word) => shape.action.has(word)) && shape.explicit.has(action[0]!)) return partial;
  const changing = action.some((word) => changeWords.has(word));
  const changes = [...shape.explicit].filter((word) => changeWords.has(word));
  const requested = action[0]!;
  if (changing) {
    if (shape.effect === effects.read) return conflict;
    if (action.length === 1 && shape.implied.has(requested) && changes.length > 0 &&
      changes.every((word) => shape.implied.has(word))) return partial;
    return changes.length > 0 ? conflict : 0;
  }
  if (action.length !== 1 || !readVerbs.has(requested)) return 0;
  if (changes.length > 0 || shape.effect === effects.write) return conflict;
  if (!shape.implied.has(requested) || ![...shape.explicit].some((word) => readVerbs.has(word))) return 0;
  if (requested === collectionRead) return context?.listScope !== undefined ? partial : 0;
  if (requested === singleRead && shape.explicit.has(collectionRead)) return conflict;
  return partial;
}

function says(said: readonly string[], phrase: readonly string[]): boolean {
  return said.some((_, start) => phrase.every((word, offset) => said[start + offset] === word));
}

export function scopeOf(text: string): Scope | undefined {
  const said = words(text);
  const callers = callerPhrases.filter((phrase) => says(said, phrase));
  const owns = namesOwn(text);
  const phrased = new Set(callers.flat());
  const kept = meaningful(text) ?? [];
  const tenant = kept.some((word) => tenantWords.has(word));
  const container = owns ? [] : kept.filter((word) => !tenantWords.has(word) && !phrased.has(word));
  const scope = { tenant, caller: callers.length > 0, own: owns, container };
  return tenant || scope.caller || scope.own || container.length > 0 ? scope : undefined;
}

export function namesOwn(text: string | undefined): boolean {
  return text !== undefined && namesOwnScope(spoken(text));
}

function scopeEvidence(shape: Shape, context: Context, scope: Scope | undefined) {
  if (scope === undefined) return { coverage: 0, containerMatch: false };
  const { tenant: tenantScope, caller: callerScope } = structured.input_scopes;
  const parents = containersOf(shape, context);
  const relevant = scope.container.length === 0 ? [] : parents.filter((input) => scope.container.every((word) => input.words.has(word)));
  const bound = relevant.length === 1 ? relevant[0]!.scope : undefined;
  const operationScope = context.listScope ?? (shape.tenant ? tenantScope : undefined);
  const coverageScope = operationScope ?? bound;
  const tenant = coverageScope === tenantScope;
  const caller = coverageScope === callerScope;
  const coverage = scope.tenant === scope.caller || !tenant && !caller ? 0 :
    scope.tenant === tenant ? partial : conflict;
  const containerMatch = scope.container.length > 0 && (relevant.length > 0 || scope.container.every((word) => shape.parents.has(word)));
  return { coverage, containerMatch };
}

export function scopeFit(shape: Shape, context: Context, scope: Scope | undefined): number {
  const { coverage, containerMatch } = scopeEvidence(shape, context, scope);
  return coverage + (containerMatch ? partial : 0);
}

const inferredTenant = scopeOf(structured.admin_segment);
export const fullMatch = exact;

export interface Fit {
  readonly tier: number;
  readonly resource: Grade;
  readonly action: number;
  readonly scope: number;
  readonly containerMatch: boolean;
  readonly listScope: string | undefined;
  readonly exactArea: boolean;
  readonly declared: boolean;
  readonly exactTarget: boolean;
  readonly exactAction: boolean;
}

export function fitOf(shape: Shape, context: Context, wanted: Intent): Fit {
  const requested = coreWords(wanted.resource);
  const operation = coreWords(wanted.action);
  const qualified = requested?.length !== wanted.resource?.length || operation?.length !== wanted.action?.length;
  const scope = wanted.scope ?? (qualified ? inferredTenant : undefined);
  const action = actionGrade(shape, operation, context);
  const exactArea = requested !== undefined && sameWords(shape.area, requested);
  const exactAction = operation !== undefined && sameWords(shape.action, operation);
  const grade = resourceGrade(shape, context, requested);
  const ancestorOnly = requested !== undefined && requested.every((term) => shape.ancestors.has(term)) &&
    grade.direct === 0 && grade.contextual === 0;
  const namesChild = operation?.some((term) => shape.target.has(term) || shape.nouns.has(term) ||
    !readVerbs.has(term) && !changeWords.has(term) && shape.summary.has(term));
  const declared = exactArea && exactAction && (!ancestorOnly || namesChild);
  const resource = declared ? { ...grade, direct: exact, contextual: 0 } : grade;
  const compatible = operation === undefined || action > 0;
  const named = requested === undefined || resource.direct > 0 || resource.contextual > 0;
  const tier = compatible && named ? fullMatch : action === conflict ? conflict : 0;
  const { coverage, containerMatch } = scopeEvidence(shape, context, scope);
  const exactTarget = requested !== undefined && (sameWords(shape.target, requested) || sameWords(shape.nouns, requested));
  const area = resource.direct > 0 && (qualified && wanted.scope === undefined && wanted.resource !== undefined
    ? sameWords(shape.fullArea, wanted.resource) : exactArea);
  return { tier, resource, action, scope: coverage, containerMatch, listScope: context.listScope, exactArea: area, exactTarget, exactAction, declared: !!declared };
}
