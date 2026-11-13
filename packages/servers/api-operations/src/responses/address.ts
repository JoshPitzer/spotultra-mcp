import { pattern } from "../shared/pattern.js";
import { responsesConfig } from "./config.js";

const { patterns } = responsesConfig.addresses;

export const ARRAY_MARKERS = pattern(patterns.array_marker);
export const UNCLOSED_INDEX = pattern(patterns.unclosed_index);
export const LEADING_MEMBER_SEPARATOR = pattern(patterns.leading_member_separator);
