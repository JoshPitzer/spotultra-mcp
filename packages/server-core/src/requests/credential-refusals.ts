import type { LoadedOperationContract } from "../contracts/index.js";
import { requestsConfig } from "./config.js";
import { secretGuidance } from "./credential-notices.js";
import { secretGiven } from "./credential-resolution.js";
import { RequestCompositionError, type StandIn } from "./types.js";

const errors = requestsConfig.errors;
const secrets = requestsConfig.secrets;

export function refuseSecrets(contract: LoadedOperationContract, values: object, standIns?: ReadonlyMap<string, StandIn>): void {
  const found = secretGiven(contract, values, standIns);
  if (found === undefined) return;
  const [before, between, after] = secrets.refused_message;
  throw new RequestCompositionError(errors.sensitive_input_unsupported, [found], [before, found.key, between, secrets.refused, after].join(""), secretGuidance());
}
