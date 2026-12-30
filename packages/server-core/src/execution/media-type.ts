import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";

const xml = pattern(executionConfig.xml.patterns.media_type);

export function isXmlMediaType(mediaType: string): boolean {
  return xml.test(mediaType);
}
