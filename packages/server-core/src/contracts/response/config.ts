import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import bounds from "../../../config/contracts/bounds.json" with { type: "json" };
import localSyntax from "../../../config/contracts/response/syntax.json" with { type: "json" };

export const responseConfig = {
  grammar: { lifecycle_kinds: grammar.lifecycle_kinds, sensitivity: grammar.sensitivity, absent_lifecycle: grammar.absent_lifecycle },
  bounds: { depth: { root_members: bounds.depth.root_members } },
  syntax: localSyntax,
};
