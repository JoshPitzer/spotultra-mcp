import { corpusRequestInputs, isObject, pattern, shared, type CatalogEntry, type JsonObject, type JsonValue, type OperationCatalog } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import { languagesConfig } from "./config.js";
import { references } from "./fill.js";
import { closed, count, integer, list, object, resultFormat, text, texts } from "./shape.js";
import type { Language, Lookup, Rejection, Remedy, Route } from "./types.js";

const { document: documentName, effects, given, members, problems } = languagesConfig;

function invalid(problem: string): never {
  refuse(errors.languages_invalid, problem);
}

async function documentIn(catalog: OperationCatalog): Promise<JsonObject> {
  try { return JSON.parse(await catalog.readText(shared.corpus.query_languages, shared.limits.contract_max_bytes)) as JsonObject; }
  catch { return invalid(problems.unreadable); }
}

function liveOperation(catalog: OperationCatalog, id: string): CatalogEntry {
  try {
    const entry = catalog.entry(id);
    if (entry.retired === undefined) return entry;
  } catch { return invalid(problems.operation); }
  return invalid(problems.operation);
}

async function requestInputs(catalog: OperationCatalog, id: string) {
  const entry = liveOperation(catalog, id);
  try { return { entry, slots: (await corpusRequestInputs(catalog, entry)).slots.filter((slot) => !slot.server_owned) }; }
  catch { return invalid(problems.operation); }
}

async function operationOf(catalog: OperationCatalog, id: string, input: JsonObject): Promise<CatalogEntry> {
  const { entry, slots } = await requestInputs(catalog, id);
  if (slots.some((slot) => slot.required && !Object.hasOwn(input, slot.key)) || Object.keys(input).some((key) => !slots.some((slot) => slot.key === key))) invalid(problems.operation);
  return entry;
}

function inputOf(value: JsonValue | undefined, known: readonly string[]): JsonObject {
  const input = object(value);
  return references(input).every((name) => known.includes(name)) ? input : invalid(problems.reference);
}

async function lookupOf(catalog: OperationCatalog, value: JsonValue | undefined): Promise<Lookup> {
  const source = closed(value, members.lookup);
  const input = inputOf(source.input, given);
  return {
    operation: await operationOf(catalog, text(source.operation), input), input,
    returns: Object.fromEntries(Object.entries(object(source.returns)).map(([name, path]) => [name, texts(path)])),
  };
}

function matcher(value: JsonValue): RegExp {
  const source = closed(value, members.pattern);
  try { return pattern({ source: text(source.source), flags: text(source.flags) }); } catch { return invalid(problems.shape); }
}

function rejectionOf(value: JsonValue): Rejection {
  const source = closed(value, members.rejection);
  return { codes: list(source.codes).map(integer), text: matcher(object(source.text)) };
}

function toolOf(value: JsonValue | undefined) {
  const source = closed(value, members.tool);
  const effect = text(source.effect);
  if (!Object.values(effects).includes(effect) || effect !== effects.read && source.rejection === undefined) invalid(problems.shape);
  return { server: text(source.server), name: text(source.name), effect, ...(source.rejection === undefined ? {} : { rejection: rejectionOf(source.rejection) }) };
}

function remedyOf(catalog: OperationCatalog, value: JsonValue): Remedy {
  const source = closed(value, members.remedy);
  return { text: matcher(object(source.text)), operation: liveOperation(catalog, text(source.operation)), reason: text(source.reason) };
}

async function routeOf(catalog: OperationCatalog, value: JsonValue, known: readonly string[]): Promise<Route> {
  const source = closed(value, members.route);
  if ((source.tool === undefined) === (source.operation === undefined)) invalid(problems.route);
  const target = {
    ...(source.when === undefined ? {} : { when: matcher(source.when) }),
    ...(source.row_limit === undefined ? {} : { row_limit: count(source.row_limit) }),
    input: inputOf(source.input, known), result: resultFormat(source.result),
    remedies: source.remedies === undefined ? [] : list(source.remedies).map((remedy) => remedyOf(catalog, remedy)),
  };
  return source.tool === undefined ? { ...target, operation: await operationOf(catalog, text(source.operation), target.input) } : { ...target, tool: toolOf(source.tool) };
}

async function languageOf(catalog: OperationCatalog, value: JsonValue): Promise<Language> {
  const source = closed(value, members.language);
  const lookup = source.lookup === undefined ? undefined : await lookupOf(catalog, source.lookup);
  const known = [...given, ...Object.keys(lookup?.returns ?? {})];
  const routes = await Promise.all(list(source.routes).map((route) => routeOf(catalog, route, known)));
  if (routes.length === 0 || routes.at(-1)?.when !== undefined) invalid(problems.route);
  return { ...(lookup === undefined ? {} : { lookup }), routes };
}

export async function loadLanguages(catalog: OperationCatalog, offered: readonly string[]): Promise<ReadonlyMap<string, Language>> {
  const { document, languages } = closed(await documentIn(catalog), members.document);
  if (document !== documentName) invalid(problems.shape);
  const names = isObject(languages) ? Object.entries(languages) : [];
  if (names.length !== offered.length || names.some(([name]) => !offered.includes(name))) invalid(problems.languages);
  return new Map(await Promise.all(names.map(async ([name, language]) => [name, await languageOf(catalog, language)] as const)));
}
