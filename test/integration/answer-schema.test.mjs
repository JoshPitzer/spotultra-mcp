import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { validateArguments } from "../../packages/gateway-core/dist/routing/argument-validation.js";
import { advertisedSchema } from "../../packages/servers/api-operations/dist/src/server/schemas.js";

const { tools } = JSON.parse(readFileSync(new URL("../../packages/servers/api-operations/config/tools.json", import.meta.url), "utf8"));

test("an answer without its form reaches the planner, and an object that is no answer is refused at the gateway with the place that is wrong", () => {
  for (const name of ["operation_plan", "operation_run"]) {
    const { input_schema: schema } = tools.find((tool) => tool.name === name);
    const check = (answer) => validateArguments({ name, inputSchema: advertisedSchema(schema) }, { goal: { operations: ["fabric/411"] }, answers: { "g1/body:displayName": answer } });
    for (const answer of ["Sales", 7, true, [{ path: "a.json" }], { value: "Sales" }]) check(answer);
    for (const answer of [{}, { name: "Sales" }, { value: "Sales", id: "x" }, { id: 5 }, { each: "x" }, { set: "some" }]) {
      assert.throws(() => check(answer), (error) => error.code === "arguments_invalid" && JSON.stringify(error.details).includes("/answers/"), `${name} ${JSON.stringify(answer)}`);
    }
  }
});
