import grammar from "../../../config/contracts/grammar.json" with { type: "json" };
import localBounds from "../../../config/contracts/lifecycle/bounds.json" with { type: "json" };
import bounds from "../../../config/contracts/bounds.json" with { type: "json" };
import runParameters from "../../../config/contracts/lifecycle/run-parameters.json" with { type: "json" };
import syntax from "../../../config/contracts/syntax.json" with { type: "json" };

export const lifecycleConfig = {
  grammar: { job_roles: grammar.job_roles, refresh_roles: grammar.refresh_roles, pagination: grammar.pagination, dispositions: grammar.dispositions, location_target_kind: grammar.location_target_kind, location_target_origins: grammar.location_target_origins, lifecycle_kinds: grammar.lifecycle_kinds },
  bounds: { ...localBounds, accepted_status: bounds.accepted_status },
  run_parameters: runParameters,
  syntax: { json: syntax.json },
};
