import { Client, isJSONRPCResultResponse, type JSONRPCResponse } from "@modelcontextprotocol/client";
import { clientsConfig } from "./config.js";

const { content_field: contentField, null_optional_fields: nullOptionalFields } = clientsConfig.results;

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function withoutNulls(value: Fields, fields: readonly string[]): Fields {
  let copy: Fields | undefined;
  for (const field of fields) {
    if (Object.hasOwn(value, field) && value[field] === null) {
      copy ??= { ...value };
      delete copy[field];
    }
  }
  return copy ?? value;
}

export function withoutNullOptionalFields<T>(result: T): T {
  if (!isFields(result)) return result;
  const content = result[contentField];
  if (!Array.isArray(content)) return result;
  const items = content.map((item: unknown) => isFields(item) ? withoutNulls(item, nullOptionalFields.content_item) : item);
  const top = withoutNulls(result, nullOptionalFields.result);
  if (top === result && items.every((item, index) => item === content[index])) return result;
  return { ...top, [contentField]: items } as T;
}

export class UpstreamClient extends Client {
  protected override _onresponse(response: JSONRPCResponse): void {
    if (isJSONRPCResultResponse(response)) {
      const result = withoutNullOptionalFields(response.result);
      if (result !== response.result) {
        super._onresponse({ ...response, result });
        return;
      }
    }
    super._onresponse(response);
  }
}
