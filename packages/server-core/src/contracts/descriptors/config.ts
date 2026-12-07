import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import bounds from "../../../config/contracts/bounds.json" with { type: "json" };
import localBounds from "../../../config/contracts/descriptors/bounds.json" with { type: "json" };
import localSyntax from "../../../config/contracts/descriptors/syntax.json" with { type: "json" };

export const descriptorsConfig = {
  grammar: { coercions: grammar.coercions, sensitivity: grammar.sensitivity, name_semantics: grammar.name_semantics },
  bounds: { depth: { root_members: bounds.depth.root_members }, ...localBounds },
  syntax: localSyntax,
};
