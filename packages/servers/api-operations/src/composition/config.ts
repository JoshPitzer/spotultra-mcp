import content from "../../config/composition/content.json" with { type: "json" };
import formats from "../../config/composition/formats.json" with { type: "json" };
import runRetention from "../../config/composition/run-retention.json" with { type: "json" };
import standIns from "../../config/composition/stand-ins.json" with { type: "json" };

export const compositionConfig = { content, formats, run_retention: runRetention, stand_ins: standIns };
