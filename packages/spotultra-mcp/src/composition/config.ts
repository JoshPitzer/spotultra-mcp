import upstreamTools from "../../config/composition/upstream-tools.json" with { type: "json" };
import errors from "../../config/composition/errors.json" with { type: "json" };

export const compositionConfig = { errors, upstream_tools: upstreamTools };
