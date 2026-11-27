import content from "../../config/composition/content.json" with { type: "json" };
import formats from "../../config/composition/formats.json" with { type: "json" };
import results from "../../config/composition/results.json" with { type: "json" };
import standIns from "../../config/composition/stand-ins.json" with { type: "json" };

export const compositionConfig = { content, formats, results, stand_ins: standIns };
