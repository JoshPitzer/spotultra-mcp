import { authenticationConfig } from "./config.js";
import type { AuthenticationRuntime } from "./runtime.js";
import type { InspectionRefusal, MicrosoftFailure } from "./types.js";

const { inspection, patterns } = authenticationConfig;
const microsoftError = new RegExp(patterns.microsoft_error.source, patterns.microsoft_error.flags);
const microsoftCode = new RegExp(patterns.microsoft_code.source, patterns.microsoft_code.flags);

export function microsoftFailure(error: unknown): MicrosoftFailure {
  if (!(error instanceof Error)) return {};
  const code = "errorCode" in error && typeof error.errorCode === "string" && microsoftError.test(error.errorCode) ? error.errorCode : undefined;
  const text = "errorMessage" in error && typeof error.errorMessage === "string" ? error.errorMessage : error.message;
  const service = microsoftCode.exec(text)?.[0];
  return { ...(code === undefined ? {} : { microsoft_error: code }), ...(service === undefined ? {} : { microsoft_code: service }) };
}

export function inspectionRefusal(runtime: AuthenticationRuntime, error: unknown): InspectionRefusal {
  const failure = microsoftFailure(error);
  const reason = runtime.accountUnavailable(error) ? "account_unavailable"
    : failure.microsoft_code !== undefined && inspection.consent_missing_codes.includes(failure.microsoft_code) ? "not_granted"
      : runtime.interactionRequired(error) ? "interaction_required"
        : "token_unavailable";
  return { refused: reason, ...failure };
}
