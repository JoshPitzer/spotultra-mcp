import expressions from "../../config/planning/expressions.json" with { type: "json" };
import answers from "../../config/planning/answers.json" with { type: "json" };
import argumentNames from "../../config/planning/arguments.json" with { type: "json" };
import codes from "../../config/planning/codes.json" with { type: "json" };
import content from "../../config/planning/content.json" with { type: "json" };
import formats from "../../config/planning/formats.json" with { type: "json" };
import errors from "../../config/planning/errors.json" with { type: "json" };
import limits from "../../config/planning/limits.json" with { type: "json" };
import readers from "../../config/planning/readers.json" with { type: "json" };
import refs from "../../config/planning/refs.json" with { type: "json" };
import runtime from "../../config/planning/runtime.json" with { type: "json" };
import texts from "../../config/planning/texts.json" with { type: "json" };
import where from "../../config/planning/where.json" with { type: "json" };
import words from "../../config/planning/words.json" with { type: "json" };
import { runRequestMembers } from "../protocol/runs.js";

export const planningConfig = { expressions, answers, arguments: { ...argumentNames, ...runRequestMembers }, codes, content, errors, formats, limits, readers, refs, runtime, texts, where, words };
