import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { CliSettings, CommandName, ConfigurationOptions, FlagOption, ListChoices, ListOption, RuntimeSettings, ValueOption } from "../configuration/types.js";
import { relocationChoice, type RelocationChoice } from "../data/relocation.js";
import { cliConfig } from "./config.js";
import { followingChoices, isListOption, selectedLists, type ListValues } from "./lists.js";

export interface Arguments {
  readonly command: CommandName | "serve";
  readonly configuration: ConfigurationOptions;
  readonly resource?: string;
  readonly section?: string;
  readonly consent: boolean;
  readonly update_corpus: boolean;
  readonly allow_sync_folder: boolean;
  readonly relocation: RelocationChoice;
  readonly cli_executable?: string;
  readonly file?: string;
}

function invalid(message: string, program: string, token = ""): never {
  throw new GatewayError(cliConfig.errors.argument_invalid, fill(message, { token, program }));
}

function commandFor(positional: readonly string[], cli: CliSettings, program: string): CommandName | "serve" {
  if (positional.length === 0) return "serve";
  const sectioned = cli.commands[cli.section_command];
  if (positional.length === sectioned.length + 1 && sectioned.every((token, index) => token === positional[index])) return cli.section_command;
  let best = 0;
  for (const [name, tokens] of Object.entries(cli.commands) as [CommandName, readonly string[]][]) {
    let matched = 0;
    while (matched < tokens.length && tokens[matched] === positional[matched]) matched += 1;
    if (matched === tokens.length) {
      if (positional.length > matched) invalid(cli.messages.unexpected_argument, program, positional[matched]);
      return name;
    }
    best = Math.max(best, matched);
  }
  return invalid(cli.messages.unknown_command, program, positional.slice(0, best + 1).join(cli.token_separator));
}

export function parseArguments(values: readonly string[], cli: CliSettings, choices: ListChoices, program: string): Arguments {
  const optionNames = new Map(Object.entries(cli.options).map(([key, name]) => [name, key as ValueOption]));
  const flagNames = new Map(Object.entries(cli.flags).map(([key, name]) => [name, key as FlagOption]));
  const strings: Partial<Record<Exclude<ValueOption, ListOption>, string>> = {};
  const lists: ListValues = {};
  const flags = new Set<FlagOption>();
  const positional: string[] = [];
  let help = false;
  for (let index = 0; index < values.length; index += 1) {
    const token = values[index]!;
    if (!token.startsWith(cli.option_prefix)) {
      positional.push(token);
      continue;
    }
    const separator = token.indexOf(cli.value_separator);
    const name = separator === -1 ? token : token.slice(0, separator);
    const inline = separator === -1 ? undefined : token.slice(separator + cli.value_separator.length);
    const option = optionNames.get(name);
    if (option !== undefined && isListOption(option, cli)) {
      const value = inline ?? values[index + 1];
      if (inline === undefined) index += 1;
      if (value === undefined || (inline === undefined && value.startsWith(cli.option_prefix))) invalid(cli.messages.list_value, program, name);
      const following = followingChoices(values, index + 1, option, choices, cli);
      lists[option] = [...lists[option] ?? [], value, ...following];
      index += following.length;
      continue;
    }
    if (option !== undefined) {
      const value = inline ?? values[index + 1];
      if (inline === undefined) index += 1;
      if (!value || value.startsWith(cli.option_prefix) || option in strings) invalid(cli.messages.option_value, program, name);
      strings[option] = value;
      continue;
    }
    const flag = flagNames.get(name);
    const isHelp = cli.help_flags.includes(name);
    if (flag === undefined && !isHelp) invalid(cli.messages.unknown_option, program, name);
    if (inline !== undefined) invalid(cli.messages.flag_value, program, name);
    if (flag === undefined) help = true;
    else {
      if (flags.has(flag)) invalid(cli.messages.flag_repeated, program, name);
      flags.add(flag);
    }
  }
  const command = help ? "help" : commandFor(positional, cli, program);
  if (command !== "help" && (flags.has("consent") || strings.resource || lists.directory_lookup) && command !== "login") invalid(cli.messages.login_only, program);
  if (command !== "help" && flags.has("stdio") && command !== "serve") invalid(cli.messages.serve_only, program);
  const setupFlags = flags.has("update_corpus") || flags.has("allow_sync_folder") || flags.has("move_data") || flags.has("leave_old_data");
  if (command !== "help" && (setupFlags || strings.corpus_repository || strings.corpus_ref) && command !== "setup") invalid(cli.messages.setup_only, program);
  if (command !== "help" && flags.has("move_data") && flags.has("leave_old_data")) invalid(cli.messages.relocation_usage, program);
  if (command !== "help" && (command === "cli_register") !== (strings.cli_executable !== undefined)) invalid(cli.messages.cli_executable_usage, program);
  if (command === "tenant_set" && (strings.tenant_id === undefined || strings.client_id !== undefined || strings.auth_mode !== undefined)) invalid(cli.messages.tenant_set_usage, program);
  const named = command === cli.section_command ? positional[cli.commands[cli.section_command].length] : undefined;
  if (command !== "help" && strings.section !== undefined && (command !== cli.section_command || named !== undefined)) invalid(cli.messages.section_usage, program);
  if (command !== "help" && strings.file !== undefined && (command !== "app_check" || strings.client_id !== undefined)) invalid(cli.messages.file_usage, program);
  const { resource, cli_executable, section: sectionOption, file, ...configuration } = strings;
  const selected = command === "help" ? {} : selectedLists(lists, choices, cli);
  const section = sectionOption ?? named;
  return {
    command,
    ...(section === undefined ? {} : { section }),
    ...(file === undefined ? {} : { file }),
    consent: flags.has("consent"),
    update_corpus: flags.has("update_corpus"),
    allow_sync_folder: flags.has("allow_sync_folder"),
    relocation: relocationChoice(flags.has("move_data"), flags.has("leave_old_data")),
    ...(resource ? { resource } : {}),
    ...(cli_executable === undefined ? {} : { cli_executable }),
    configuration: { ...configuration, ...selected },
  };
}
