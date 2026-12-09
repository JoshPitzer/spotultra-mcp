import { shared } from "../../shared/config.js";
import { pattern } from "../../shared/pattern.js";
import { loaderConfig } from "./config.js";
import { loadOperationContractUnsafe } from "./document.js";
import type { LoadedOperationContract } from "../model/types.js";
import { KEYS } from "../schema/vocabulary.js";
import { OperationContractError, fail } from "../validation/errors.js";
import { utf8Bytes } from "../validation/json.js";
import { createContractValidationContext } from "../validation/options.js";
import type { ContractLoaderOptions, ContractValidationContext } from "../validation/options.js";

const LOADER_PROVENANCE = new WeakSet<object>();
const JSON_SYNTAX = loaderConfig.syntax.json;
const JSON_WHITESPACE = pattern(shared.patterns.whitespace_run);

export function hasLoaderProvenance(value: unknown): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  return LOADER_PROVENANCE.has(value);
}

function loadDocumentWithinOptions(input: unknown, context: ContractValidationContext): LoadedOperationContract {
  let loaded: LoadedOperationContract;
  try {
    loaded = loadOperationContractUnsafe(context, input);
  } catch (error) {
    if (error instanceof OperationContractError) {
      throw error;
    }
    throw new OperationContractError("invalid_contract");
  }
  LOADER_PROVENANCE.add(loaded);
  return loaded;
}

function loadJsonWithinOptions(input: string | Uint8Array, context: ContractValidationContext): LoadedOperationContract {
  let text: string;
  try {
    text = decodeOperationContractInput(input);
  } catch (error) {
    if (error instanceof OperationContractError) {
      throw error;
    }
    throw new OperationContractError("invalid_contract");
  }

  if (countTopLevelJsonKey(text, KEYS.execution_identity) > 1) {
    throw new OperationContractError("invalid_contract");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OperationContractError("invalid_contract");
  }

  return loadDocumentWithinOptions(parsed, context);
}

function countTopLevelJsonKey(text: string, wanted: string): number {
  let depth = 0;
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === JSON_SYNTAX.object_open) { depth += 1; continue; }
    if (character === JSON_SYNTAX.object_close) { depth -= 1; continue; }
    if (character !== JSON_SYNTAX.string_quote) {continue;}
    const start = index;
    index += 1;
    let escaped = false;
    for (; index < text.length; index += 1) {
      const current = text[index];
      if (escaped) { escaped = false; continue; }
      if (current === JSON_SYNTAX.escape) { escaped = true; continue; }
      if (current === JSON_SYNTAX.string_quote) {break;}
    }
    if (depth !== 1 || index >= text.length) {continue;}
    let next = index + 1;
    while (next < text.length && JSON_WHITESPACE.test(text[next] as string)) {next += 1;}
    if (text[next] !== JSON_SYNTAX.name_separator) {continue;}
    try {
      if (JSON.parse(text.slice(start, index + 1)) === wanted) {count += 1;}
    } catch {}
  }
  return count;
}

function decodeOperationContractInput(input: string | Uint8Array): string {
  if (typeof input === "string") {

    if (input.length > shared.limits.contract_max_bytes) {
      fail();
    }
    const byteLength = utf8Bytes(input);
    if (byteLength === 0 || byteLength > shared.limits.contract_max_bytes) {
      fail();
    }
    return input;
  }

  if (!(input instanceof Uint8Array)) {
    fail();
  }
  if (input.byteLength === 0 || input.byteLength > shared.limits.contract_max_bytes) {
    fail();
  }

  return new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(input);
}

export function loadOperationContractJson(input: string | Uint8Array, options: ContractLoaderOptions): LoadedOperationContract { return loadJsonWithinOptions(input, createContractValidationContext(options)); }
