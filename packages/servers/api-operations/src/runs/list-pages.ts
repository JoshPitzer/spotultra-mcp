import { collectionPath, isObject, type JsonObject } from "@spotultra/server-core";
import { recordsOf } from "./match.js";
import type { ListRead } from "./types.js";

function without(body: JsonObject, path: readonly string[]): JsonObject {
  const [head, ...rest] = path;
  const { [head!]: held, ...others } = body;
  if (rest.length === 0 || !isObject(held)) return others;
  const inner = without(held as JsonObject, rest);
  return Object.keys(inner).length === 0 ? others : { ...others, [head!]: inner };
}

export function besideRecords(body: unknown, lists: readonly string[]): JsonObject | undefined {
  const paths = lists.map(collectionPath).filter((path): path is readonly string[] => path !== undefined && path.length > 0);
  return !isObject(body) || paths.length === 0 ? undefined : paths.reduce(without, body as JsonObject);
}

export class ListPages {
  private readonly found = new Map<string, unknown[]>();
  private beside: JsonObject | undefined;

  constructor(private readonly lists: readonly string[]) {}

  add(body: unknown): void {
    this.beside ??= besideRecords(body, this.lists);
    for (const list of this.lists) {
      const page = recordsOf(body, list);
      if (page === undefined) continue;
      const held = this.found.get(list) ?? [];
      for (const record of page) held.push(record);
      this.found.set(list, held);
    }
  }

  read(list: string): Pick<ListRead, "records" | "unreturned" | "beside"> {
    const records = this.found.get(list);
    return { records: records ?? [], ...(records === undefined ? { unreturned: true as const } : {}), ...(this.beside === undefined ? {} : { beside: this.beside }) };
  }
}
