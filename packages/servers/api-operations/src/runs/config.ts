import disk from "../../config/runs/disk.json" with { type: "json" };
import errors from "../../config/runs/errors.json" with { type: "json" };
import limits from "../../config/runs/limits.json" with { type: "json" };
import texts from "../../config/runs/texts.json" with { type: "json" };

export const runsConfig = { disk, errors, limits, texts };
