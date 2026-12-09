import { performance } from "node:perf_hooks";
import { isObject, pattern, shared } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { itemFolder, jsonFile, places, relativePath } from "../layout/paths.js";
import { body, read, withCall, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { type ConfiguredOperation, operationFor, operations, slotValues } from "../operations/table.js";
import { errors, stepError } from "../shared/errors.js";
import { fileAnswer } from "../work/answers.js";
import { completed, failed, requireSubject, type Final, type StepContext } from "../work/steps.js";
import { isPersonal, target, type Target } from "./common.js";
import { errorCode } from "./codes.js";
import { toolsConfig } from "./config.js";

const settings = toolsConfig.queries;
const columnName = pattern(settings.column_name);
const daxValue = pattern(settings.dax_error.value);
const digits = pattern(settings.dax_error.digits);
const markup = pattern(settings.dax_error.markup);
const safeSegment = pattern(shared.patterns.safe_filename);
const limits = layoutConfig.query_location_limits;

interface QueryAnswer {
  readonly answer: { readonly answer: unknown } | { readonly error: string; readonly error_code: string | null };
  readonly seconds: number;
}

function daxError(text: string): string {
  const found = [...text.matchAll(daxValue)].map((match) => match[1] ?? "").find((value) => !digits.test(value));
  return (found ?? text.slice(0, settings.dax_error.max_length)).replace(markup, "").slice(0, settings.dax_error.max_length);
}

function daxFailure(text: string, carrier: unknown): { readonly error: string; readonly error_code: string | null } {
  return { error: daxError(text), error_code: errorCode(carrier, settings.dax_error.code_members) };
}

function renamed(row: unknown): unknown {
  if (!isObject(row)) return row;
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace(columnName, settings.column_replacement), value]));
}

function elapsed(started: number): number {
  const factor = settings.digit_base ** settings.seconds_digits;
  return Math.round((performance.now() - started) / settings.milliseconds_per_second * factor) / factor;
}

async function runQuery(call: Call, operation: ConfiguredOperation, on: Target, query: string): Promise<QueryAnswer> {
  const started = performance.now();
  const answer = await read(call, operation, slotValues(operation, { ...on, queries: [{ [operationsConfig.query_body.query]: query }], include_nulls: operationsConfig.query_body.include_nulls }));
  if (!answer.ok) {
    const text = typeof answer.failure.error_text === "string" ? answer.failure.error_text : JSON.stringify(answer.failure);
    return { answer: daxFailure(text, text), seconds: elapsed(started) };
  }
  const value = await body(call, answer);
  const results = isObject(value) ? value[settings.results_member] : undefined;
  const result = Array.isArray(results) ? results[0] : undefined;
  if (!isObject(result)) return { answer: { error: stepError(errors.query_failed).message, error_code: null }, seconds: elapsed(started) };
  if (result[settings.error_member] !== undefined) return { answer: daxFailure(JSON.stringify(result), result), seconds: elapsed(started) };
  const tables = result[settings.tables_member];
  const table = Array.isArray(tables) ? tables[0] : undefined;
  const rows = isObject(table) ? table[settings.rows_member] : undefined;
  return { answer: { answer: Array.isArray(rows) ? rows.map(renamed) : [] }, seconds: elapsed(started) };
}

async function queryOperation(call: Call, on: Target): Promise<ConfiguredOperation> {
  return operationFor(operations.execute_queries, await isPersonal(call, on.workspace));
}

export async function readModelShape(step: StepContext): Promise<Final> {
  const on = target(step);
  const subject = requireSubject(step);
  return withCall(step.environment, undefined, async (call) => {
    const operation = await queryOperation(call, on);
    const shape = places.shape;
    await step.environment.downloads.clear([...itemFolder(subject, on.item), ...shape]);
    for (const [name, query] of Object.entries(settings.shape)) {
      const answered = await runQuery(call, operation, on, query);
      const inItem = [...shape, jsonFile(name)];
      await fileAnswer(step, inItem, [...itemFolder(subject, on.item), ...inItem], answered.answer, answered.seconds);
    }
    return completed();
  });
}

interface Listed {
  readonly file: readonly string[];
  readonly query: string;
  readonly fallback: readonly Listed[];
}

function plainLocation(value: unknown): readonly string[] | undefined {
  if (typeof value !== "string") return undefined;
  const segments = relativePath(value);
  return segments.every((segment) => safeSegment.test(segment) && segment !== shared.paths.current_segment && segment !== shared.paths.parent_segment) ? segments : undefined;
}

function folderLocation(value: unknown): readonly string[] | undefined {
  const segments = plainLocation(value);
  return segments !== undefined && segments.join(layoutConfig.path_separator).length <= limits.folder_characters ? segments : undefined;
}

function fileLocation(value: unknown): readonly string[] | undefined {
  const segments = plainLocation(value);
  if (segments === undefined) return undefined;
  const folder = segments.slice(0, -1).join(layoutConfig.path_separator);
  return folder.length <= limits.folder_characters && segments.at(-1)!.length <= limits.file_characters ? segments : undefined;
}

function listed(value: unknown, nested: boolean): Listed | string {
  if (!isObject(value)) return JSON.stringify(value);
  const file = fileLocation(value.file);
  if (file === undefined) return String(value.file);
  if (typeof value.query !== "string") return String(value.file);
  const fallback = nested || value.fallback === undefined ? [] : Array.isArray(value.fallback) ? value.fallback.map((entry) => listed(entry, true)) : [JSON.stringify(value.fallback)];
  const refused = fallback.find((entry): entry is string => typeof entry === "string");
  if (refused !== undefined) return refused;
  return { file, query: value.query, fallback: fallback as Listed[] };
}

export async function runQueries(step: StepContext): Promise<Final> {
  const on = target(step);
  const subject = requireSubject(step);
  const cleared = step.args[operationsConfig.arguments.clear];
  const asked = step.args[operationsConfig.arguments.queries];
  const clear = Array.isArray(cleared) ? cleared.map(folderLocation) : [];
  const entries = Array.isArray(asked) ? asked.map((entry) => listed(entry, false)) : [];
  const badFolder = (Array.isArray(cleared) ? cleared : []).find((_value, index) => clear[index] === undefined);
  if (badFolder !== undefined) return failed(stepError(errors.query_location_invalid, String(badFolder)));
  const badQuery = entries.find((entry): entry is string => typeof entry === "string");
  if (badQuery !== undefined) return failed(stepError(errors.query_location_invalid, badQuery));
  const queries = layoutConfig.queries_folder;
  const base = [...itemFolder(subject, on.item), queries];
  return withCall(step.environment, undefined, async (call) => {
    const operation = await queryOperation(call, on);
    for (const folder of clear) await step.environment.downloads.clear([...base, ...folder!]);
    const file = async (entry: Listed): Promise<QueryAnswer> => {
      const answered = await runQuery(call, operation, on, entry.query);
      await fileAnswer(step, [queries, ...entry.file], [...base, ...entry.file], answered.answer, answered.seconds);
      return answered;
    };
    for (const entry of entries as Listed[]) {
      const answered = await file(entry);
      if ("error" in answered.answer) for (const fallback of entry.fallback) await file(fallback);
    }
    return completed();
  });
}

