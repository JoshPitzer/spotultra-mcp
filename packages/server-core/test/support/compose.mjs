import { mock } from "node:test";

export function installComposeMock(origin) {
  mock.module(new URL("../../dist/src/execution/compose.js", import.meta.url).href, {
    exports: {
      composeResolved: (_input, operation, values) => ({
        method: operation.contract.method,
        url: origin + operation.contract.path.replace(/\{(\w+)\}/g, (_whole, name) => values[`path:${name}`]),
        headers: {},
      }),
    },
  });
}
