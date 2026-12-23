import type { JsonObject, JsonValue } from "@spotultra/server-core";

export interface Answer {
  readonly content: JsonValue;
  readonly beside: JsonObject;
}
