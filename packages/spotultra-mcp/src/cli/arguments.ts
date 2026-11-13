import { GatewayError } from "@spotultra/gateway-core";
import type { ConfigurationOptions } from "../configuration/types.js";

export interface Arguments {
  readonly command: "serve" | "setup" | "login" | "status" | "logout" | "help";
  readonly configuration: ConfigurationOptions;
  readonly resource?: string;
  readonly consent: boolean;
}

export function parseArguments(values: readonly string[]): Arguments {
  const strings: Record<string, string> = {};
  const flags = new Set<string>();
  const positional: string[] = [];
  const stringFlags = new Set(["--config", "--home", "--data-home", "--corpus-root", "--tenant", "--client-id", "--auth-mode", "--resource"]);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    if (stringFlags.has(value)) {
      const next = values[index + 1];
      if (!next || next.startsWith("--") || value in strings) throw new GatewayError("cli_argument_invalid", "A CLI option needs one value and must not be repeated.");
      strings[value] = next;
      index += 1;
    } else if (["--help", "--stdio", "--consent"].includes(value)) {
      if (flags.has(value)) throw new GatewayError("cli_argument_invalid", "A CLI flag must not be repeated.");
      flags.add(value);
    } else if (value.startsWith("-")) throw new GatewayError("cli_argument_invalid", "An unknown CLI option was supplied.");
    else positional.push(value);
  }
  let command: Arguments["command"];
  if (flags.has("--help")) command = "help";
  else if (positional.length === 0) command = "serve";
  else if (positional.length === 1 && positional[0] === "setup") command = "setup";
  else if (positional.length === 2 && positional[0] === "auth" && ["login", "status", "logout"].includes(positional[1]!)) command = positional[1] as "login" | "status" | "logout";
  else throw new GatewayError("cli_argument_invalid", "Use the stdio gateway or an explicit auth login, status, or logout command.");
  if ((flags.has("--consent") || strings["--resource"]) && command !== "login") throw new GatewayError("cli_argument_invalid", "Consent and resource options apply only to explicit login.");
  if (flags.has("--stdio") && command !== "serve") throw new GatewayError("cli_argument_invalid", "The stdio flag applies only to gateway startup.");
  return {
    command,
    consent: flags.has("--consent"),
    ...(strings["--resource"] ? { resource: strings["--resource"] } : {}),
    configuration: {
      ...(strings["--config"] ? { profile: strings["--config"] } : {}),
      ...(strings["--home"] ? { home: strings["--home"] } : {}),
      ...(strings["--data-home"] ? { data_home: strings["--data-home"] } : {}),
      ...(strings["--corpus-root"] ? { corpus_root: strings["--corpus-root"] } : {}),
      ...(strings["--tenant"] ? { tenant_id: strings["--tenant"] } : {}),
      ...(strings["--client-id"] ? { client_id: strings["--client-id"] } : {}),
      ...(strings["--auth-mode"] ? { auth_mode: strings["--auth-mode"] } : {}),
    },
  };
}
