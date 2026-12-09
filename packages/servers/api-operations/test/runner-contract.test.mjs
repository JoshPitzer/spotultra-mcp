import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("runner declarations accept legacy void-close injection and expose built-in cleanup completion", async () => {
  await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL("../../../../node_modules/typescript/bin/tsc", import.meta.url)),
    "--ignoreConfig", "--noEmit", "--strict", "--skipLibCheck", "--module", "NodeNext", "--target", "ESNext", "--resolveJsonModule",
    fileURLToPath(new URL("./fixtures/runner-contract.mts", import.meta.url)),
  ]);
});
