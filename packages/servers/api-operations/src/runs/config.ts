import codes from "../../config/runs/codes.json" with { type: "json" };
import disk from "../../config/runs/disk.json" with { type: "json" };
import errors from "../../config/runs/errors.json" with { type: "json" };
import limits from "../../config/runs/limits.json" with { type: "json" };
import members from "../../config/runs/members.json" with { type: "json" };
import texts from "../../config/runs/texts.json" with { type: "json" };

export const runsConfig = { codes, disk, errors, limits, members, texts };
