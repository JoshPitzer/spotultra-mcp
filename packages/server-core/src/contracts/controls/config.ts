import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import localBounds from "../../../config/contracts/controls/bounds.json" with { type: "json" };
import bounds from "../../../config/contracts/bounds.json" with { type: "json" };

export const controlsConfig = {
  grammar: { ownership: grammar.ownership, required_wrapper_when: grammar.required_wrapper_when, member_group_choose: grammar.member_group_choose, lifecycle_kinds: grammar.lifecycle_kinds, sensitivity: grammar.sensitivity, concurrency: grammar.concurrency },
  bounds: { ...localBounds, depth: bounds.depth },
};
