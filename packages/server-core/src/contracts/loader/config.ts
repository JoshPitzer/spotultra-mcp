import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import syntax from "../../../config/contracts/syntax.json" with { type: "json" };

export const loaderConfig = {
  grammar: { not_found_status: grammar.not_found_status, lifecycle_kinds: grammar.lifecycle_kinds, read_effect: grammar.read_effect },
  syntax: { json: syntax.json },
};
