import { contractOf, corpusRoot } from "./corpus.mjs";
import { server as connectServer } from "./server.mjs";
import { tenant as routeTenant } from "./tenant.mjs";

export { json } from "../../../../../test/support/http-response.mjs";
export { tools, errors, layout, work, context } from "./config.mjs";
export { corpusRoot, contractOf, bodyOf } from "./corpus.mjs";
export { guid, project } from "./ids.mjs";
export { dataFolder, readJson, writeJson, writePayload, projectWork, projectAnswers, interruptedStep } from "./fixtures.mjs";

export function tenant(handlers) {
  return routeTenant(handlers, contractOf);
}

export async function server(t, fake, folder, redact = (value) => value, waits = undefined) {
  return connectServer(t, fake, { corpusRoot, folder, redact, waits });
}
