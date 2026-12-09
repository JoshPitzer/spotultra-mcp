import type { LoadedOperationContract } from "../../../contracts/index.js";
import type { RequestEnum } from "../../../ports/index.js";

export interface ResponseTarget {
  readonly contract: LoadedOperationContract;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly status: number;
}
