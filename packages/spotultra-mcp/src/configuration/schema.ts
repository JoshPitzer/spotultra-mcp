import { Ajv, type Plugin, type ValidateFunction } from "ajv";
import formatsModule, { type FormatsPluginOptions } from "ajv-formats";
import { GatewayError, isObject } from "@spotultra/gateway-core";
import { configurationConfig } from "./config.js";

const { errors } = configurationConfig;

function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
}

export function validator(schema: unknown): ValidateFunction {
  if (!isObject(schema)) throw refusal(errors.schema_invalid);
  const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: true });
  const addFormats = formatsModule as unknown as Plugin<FormatsPluginOptions>;
  addFormats(ajv);
  return ajv.compile(schema);
}

export function validated<T>(validate: ValidateFunction, value: unknown): T {
  if (!validate(value)) throw refusal(errors.schema_mismatch);
  return value as T;
}
