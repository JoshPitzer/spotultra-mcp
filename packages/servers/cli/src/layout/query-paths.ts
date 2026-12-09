import { pattern, shared } from "@spotultra/server-core";
import { layoutConfig } from "./config.js";
import { relativePath } from "./paths.js";

const safeSegment = pattern(shared.patterns.safe_filename);
const limits = layoutConfig.query_location_limits;

function plainLocation(value: unknown): readonly string[] | undefined {
  if (typeof value !== "string") return undefined;
  const segments = relativePath(value);
  return segments.every((segment) => safeSegment.test(segment) && segment !== shared.paths.current_segment && segment !== shared.paths.parent_segment) ? segments : undefined;
}

export function queryFolderLocation(value: unknown): readonly string[] | undefined {
  const segments = plainLocation(value);
  return segments !== undefined && segments.join(layoutConfig.path_separator).length <= limits.folder_characters ? segments : undefined;
}

export function queryFileLocation(value: unknown): readonly string[] | undefined {
  const segments = plainLocation(value);
  if (segments === undefined) return undefined;
  const folder = segments.slice(0, -1).join(layoutConfig.path_separator);
  return folder.length <= limits.folder_characters && segments.at(-1)!.length <= limits.file_characters ? segments : undefined;
}
