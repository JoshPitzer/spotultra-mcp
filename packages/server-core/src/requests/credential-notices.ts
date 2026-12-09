import type { LoadedOperationContract } from "../contracts/index.js";
import type { JsonObject } from "../shared/json.js";
import { credentialModel } from "./credential-model.js";
import { requestsConfig } from "./config.js";

const secrets = requestsConfig.secrets;

export function secretGuidance(): JsonObject {
  const { guidance, reply } = secrets;
  return { [reply.guidance]: { [reply.instruction]: guidance.instruction.join(guidance.address), [reply.address]: guidance.address } };
}

export interface SecretInput {
  readonly key: string;
  readonly when: string;
}

export function secretInputs(contract: LoadedOperationContract): readonly SecretInput[] {
  const { when } = secrets.inputs;
  const { unsupported, conditional } = credentialModel(contract);
  return [
    ...unsupported.map((entry) => ({ key: entry.path, when: when.always })),
    ...conditional.map((key) => ({ key, when: when.address })),
  ];
}

export function secretInputsNotice(entries: readonly SecretInput[], named: string = secrets.reply.key): JsonObject {
  if (!entries.length) return {};
  const { inputs, guidance, reply } = secrets;
  const members = entries.map((entry) => ({ [named]: entry.key, [reply.when]: entry.when }));
  return { [reply.secret_inputs]: { [reply.members]: members, [reply.instruction]: inputs.instruction.join(guidance.address), [reply.address]: guidance.address } };
}

export function secretInputMark(when: string): JsonObject {
  const { inputs, reply } = secrets;
  return { [reply.secret_input]: { [reply.when]: when, [reply.says]: inputs.marked.join(reply.secret_inputs) } };
}
