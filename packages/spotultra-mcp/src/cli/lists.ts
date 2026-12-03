import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { CliSettings, ListChoices, ListOption, ValueOption } from "../configuration/types.js";
import { cliConfig } from "./config.js";

export type ListValues = Partial<Record<ListOption, readonly string[]>>;

export function isListOption(option: ValueOption, cli: CliSettings): option is ListOption {
  return Object.hasOwn(cli.lists.options, option);
}

function listItems(tokens: readonly string[], cli: CliSettings): readonly string[] {
  const separator = new RegExp(cli.lists.separator.source, cli.lists.separator.flags);
  return [...new Set(tokens.flatMap((token) => token.split(separator)).filter((item) => item !== ""))];
}

function chosen(items: readonly string[], option: ListOption, choices: ListChoices): boolean {
  return items.length > 0 && items.every((item) => choices[option].includes(item));
}

export function followingChoices(values: readonly string[], start: number, option: ListOption, choices: ListChoices, cli: CliSettings): readonly string[] {
  const end = values.findIndex((value, index) => index >= start && (value.startsWith(cli.option_prefix) || !chosen(listItems([value], cli), option, choices)));
  return values.slice(start, end === -1 ? values.length : end);
}

function refused(option: ListOption, tokens: readonly string[], choices: ListChoices, cli: CliSettings): GatewayError {
  const { empty } = cli.lists.options[option];
  const message = fill(cli.messages.list_invalid, {
    token: cli.options[option],
    received: tokens.join(cli.token_separator),
    allowed: choices[option].join(cli.lists.shown_separator),
  });
  return new GatewayError(cliConfig.errors.argument_invalid, empty === undefined ? message : message + fill(cli.messages.list_empty, { empty }));
}

export function selectedList(option: ListOption, tokens: readonly string[], choices: ListChoices, cli: CliSettings): readonly string[] {
  const items = listItems(tokens, cli);
  const { empty } = cli.lists.options[option];
  if (empty !== undefined && items.length === 1 && items.includes(empty)) return [];
  if (chosen(items, option, choices)) return items;
  throw refused(option, tokens, choices, cli);
}

export function selectedLists(tokens: ListValues, choices: ListChoices, cli: CliSettings): ListValues {
  return Object.fromEntries((Object.entries(tokens) as [ListOption, readonly string[]][]).map(([option, given]) => [option, selectedList(option, given, choices, cli)]));
}
