import { replaceFetch, replaceWaits } from "../../../../test/support/process.mjs";
import { createCorpusExecutor } from "../../dist/src/index.js";

export function corpusExecutor(t, { fetch, sleep, ...input }) {
  replaceFetch(t, fetch);
  if (sleep !== undefined) replaceWaits(t, (milliseconds, _value, options) => sleep(milliseconds, options?.signal));
  return createCorpusExecutor(input);
}
