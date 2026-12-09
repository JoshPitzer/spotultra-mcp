import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import type { DataLocationState } from "../data/status.js";
import { dataConfig } from "../data/config.js";
import { onboardingConfig } from "../configuration/onboarding.js";
import { lookupScopes, permissionName } from "../credentials/policy.js";
import { programFor } from "../instructions/pages.js";

const steps = onboardingConfig.steps;

export function onboardingPending(location: DataLocationState, signIn: JsonObject): readonly OnboardingStep[] {
  const pending: OnboardingStep[] = [];
  if (location.state !== dataConfig.status.states.ready) pending.push(steps.data);
  if (signIn.configured !== true) pending.push(steps.sign_in);
  else if (signIn.account_selected !== true) pending.push(steps.account);
  return pending;
}

interface DirectoryLookup {
  readonly enabled: boolean;
  readonly kinds: Readonly<Record<string, boolean>>;
  readonly chosen: readonly string[];
  readonly message: string;
}

export function directoryLookup(configuration: ApplicationConfiguration, signIn: JsonObject): JsonObject {
  const settings = configuration.settings.directory_lookup;
  const program = programFor(configuration);
  const chosen = [...configuration.authentication.directory_lookup ?? []];
  const recorded = (signIn.optional_resources as Record<string, readonly string[]> | undefined)?.[settings.resource];
  const held = new Set(lookupScopes(configuration, recorded).map((scope) => permissionName(configuration, scope)));
  const kinds = Object.fromEntries(Object.entries(configuration.lookup_kinds).map(([kind, scopes]) => [kind, chosen.includes(kind) && scopes.every((scope) => held.has(scope.toLowerCase()))]));
  const enabled = Object.keys(kinds).filter((kind) => kinds[kind]);
  const shown = (names: readonly string[]): string => names.length ? names.join(settings.shown_separator) : settings.messages.nothing_granted;
  const message = configuration.authentication.mode !== onboardingConfig.lookup_mode ? settings.messages.mode_unsupported
    : chosen.length === 0 ? fill(settings.messages.not_chosen, { program })
      : enabled.length === chosen.length ? fill(settings.messages.enabled, { enabled: shown(enabled) })
        : fill(settings.messages.not_granted, { chosen: shown(chosen), enabled: shown(enabled), program });
  return { enabled: enabled.length > 0, kinds, chosen, message } satisfies DirectoryLookup;
}
