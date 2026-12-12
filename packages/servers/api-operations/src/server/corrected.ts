import { fromJsonSchema } from "@modelcontextprotocol/server";
import { ApiOperationsError, isObject, normalizedToolQuery, type JsonObject } from "@spotultra/server-core";

type InputSchema<T> = ReturnType<typeof fromJsonSchema<T>>;

export function correctedSchema<T>(schema: JsonObject, field: string | undefined, applies?: (input: JsonObject) => boolean): InputSchema<T> {
  const base = fromJsonSchema<T>(schema);
  if (field === undefined) return base;
  const { "~standard": standard } = base;
  const validate: typeof standard.validate = async (data) => {
    if (!isObject(data) || data[field] === undefined || applies?.(data) === false) return standard.validate(data);
    let query;
    try {
      query = normalizedToolQuery(data[field]);
    } catch (error) {
      if (!(error instanceof ApiOperationsError)) throw error;
      const { [field]: _query, ...rest } = data;
      const checked = await standard.validate(rest);
      return { issues: [{ message: error.message }, ...(checked.issues ?? [])] };
    }
    return standard.validate({ ...data, [field]: query });
  };
  return { ...base, "~standard": { ...standard, validate } };
}
