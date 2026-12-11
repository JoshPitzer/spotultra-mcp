import { createApiOperationsRuntime } from "../../dist/src/runtime.js";

export async function offlineRuntime(t, context, root) {
  const runtime = await createApiOperationsRuntime({ corpus_root: root, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => { throw new Error("no network in this test"); } });
  t.after(() => runtime.close());
  return runtime;
}
