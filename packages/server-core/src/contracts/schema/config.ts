import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import keys from "../../../config/contracts/keys.json" with { type: "json" };
import patterns from "../../../config/contracts/patterns.json" with { type: "json" };
import selector from "../../../config/contracts/selector.json" with { type: "json" };

export const schemaConfig = {
  grammar: { closed_keys: grammar.closed_keys, execution_identities: grammar.execution_identities, name_semantics: grammar.name_semantics },
  keys,
  patterns,
  selector,
};
