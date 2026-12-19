import type { JsonObject } from "@spotultra/server-core";
import { operationsConfig } from "./operations/config.js";
import type { Entry } from "./outcomes/store.js";
import { errors, refuse } from "./shared/errors.js";
import type { ToolHandlers } from "./tools/index.js";
import { begin, status, type Environment, type ToolDefinition, type ToolWork } from "./work/steps.js";

const argumentNames: readonly string[] = Object.values(operationsConfig.arguments);

function argumentsOf(entry: Entry): JsonObject {
  return Object.fromEntries(Object.entries(entry.handle).filter(([key]) => argumentNames.includes(key)));
}

export function createWorkDispatcher(tools: readonly ToolDefinition[], toolHandlers: Readonly<Record<string, ToolHandlers>>, runtime: { readonly environment: Environment; readonly run?: <T>(work: () => Promise<T>) => Promise<T> }): (key: string, request: JsonObject, signal: AbortSignal) => Promise<JsonObject> {
  const works = new Map<string, ToolWork>(Object.entries(toolHandlers));
  const keys = new Set(tools.map((tool) => tool.key));
  const started = tools.filter((tool) => tool.status_tool !== undefined);
  if (started.some((tool) => toolHandlers[tool.key] === undefined) || Object.keys(toolHandlers).some((key) => !keys.has(key))) refuse(errors.tools_unmatched);
  const reported = new Map<string, Set<string>>();
  for (const tool of started) {
    const set = reported.get(tool.status_tool!) ?? new Set<string>();
    set.add(tool.key);
    reported.set(tool.status_tool!, set);
  }
  if ([...reported.keys()].some((name) => !keys.has(name))) refuse(errors.tools_unmatched);
  const dispatch = async (key: string, request: JsonObject, signal: AbortSignal): Promise<JsonObject> => {
    const tool = tools.find((candidate) => candidate.key === key)!;
    const handlers = toolHandlers[key];
    if (handlers !== undefined) {
      handlers.check?.(request, runtime.environment.operations, runtime.environment.policies);
      return begin(runtime.environment, tool, request, handlers, (args) => args);
    }
    return status(runtime.environment, request, reported.get(key) ?? new Set(), works, argumentsOf, signal);
  };
  return (key, request, signal) => runtime.run === undefined ? dispatch(key, request, signal) : runtime.run(() => dispatch(key, request, signal));
}
