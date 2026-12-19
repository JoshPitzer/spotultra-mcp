import snapshot from "../../config/shared/exchange.json" with { type: "json" };
import errors from "../../config/shared/errors.json" with { type: "json" };
import tools from "../../config/tools.json" with { type: "json" };

export const sharedConfig = { errors, tools: tools.tools };

export const exchange = Object.freeze({
  ...snapshot,
  arguments: Object.freeze(snapshot.arguments),
  controls: Object.freeze(snapshot.controls),
  statuses: Object.freeze(snapshot.statuses),
  workspace: Object.freeze(snapshot.workspace),
  values: Object.freeze(snapshot.values),
  kinds: Object.freeze(snapshot.kinds),
  definition_part: Object.freeze(snapshot.definition_part),
  members: Object.freeze(snapshot.members),
});
