import { createRecordedWrites, type WriteRecord } from "../execution/recorded-write.js";
import { createUncertainWrites } from "../storage/uncertain-writes.js";

export function createWriteRecord(root?: string): WriteRecord {
  return createRecordedWrites(createUncertainWrites(root));
}
