import { catalogConfig, pattern, shared, type OperationCatalog } from "@spotultra/server-core";
import type { PlanningOperation } from "../planning/index.js";
import type { AcceptedReads } from "../runs/runner-types.js";
import { compositionConfig } from "./config.js";

const placeholderSegment = pattern(compositionConfig.formats.location.placeholder);
const { segment_start: segmentStart, segment_end: segmentEnd, segment_flags: segmentFlags, captured, segment_parts: segmentParts, escape_with: escapeWith } = compositionConfig.formats.location;
const escaped = pattern(compositionConfig.formats.location.escaped);

export function createAcceptedReads(catalog: OperationCatalog, describe: (id: string) => PlanningOperation | undefined): AcceptedReads {
  function readAtPath(id: string, pathOf: (written: string) => string): PlanningOperation | undefined {
    const written = catalog.list().find((candidate) => candidate.id === id);
    const path = written === undefined ? undefined : pathOf(written.path);
    const reads = written === undefined ? [] : catalog.list().filter((candidate) => candidate.id !== id && candidate.retired === undefined && candidate.effect === catalogConfig.effects.read && candidate.method === shared.http.methods.get && candidate.host === written.host && candidate.path === path);
    const read = reads.find((candidate) => candidate.deprecated === undefined) ?? reads[0];
    return read === undefined ? undefined : describe(read.id);
  }
  return {
    readOnPath(id: string) {
      return readAtPath(id, (written) => written);
    },
    readOfRecord(id: string) {
      return readAtPath(id, (written) => written.slice(0, Math.max(written.lastIndexOf(shared.paths.separator), 0)));
    },
    readAt(location: string) {
      let target: URL;
      try { target = new URL(location, compositionConfig.formats.location.base); } catch { return undefined; }
      const actual = target.pathname.split(shared.paths.separator).filter((segment) => segment.length > 0).map((segment) => decodeURIComponent(segment));
      let best: { entry: ReturnType<OperationCatalog["list"]>[number]; values: Record<string, string>; literals: number } | undefined;
      for (const entry of catalog.list()) {
        if (entry.retired !== undefined || entry.effect !== catalogConfig.effects.read || entry.method !== shared.http.methods.get || entry.host.toLowerCase() !== target.host.toLowerCase()) continue;
        const template = entry.path.split(shared.paths.separator).filter((segment) => segment.length > 0);
        if (template.length !== actual.length) continue;
        const values: Record<string, string> = {};
        let literals = 0;
        const fits = template.every((segment, index) => {
          const names = [...segment.matchAll(placeholderSegment)].map((found) => found[1]!);
          if (names.length === 0) { literals += 1; return segment.toLowerCase() === actual[index]!.toLowerCase(); }
          const shape = new RegExp(segmentStart + segment.split(placeholderSegment).filter((_, at) => at % segmentParts === 0).map((literal) => literal.replace(escaped, escapeWith)).join(captured) + segmentEnd, segmentFlags);
          const found = shape.exec(actual[index]!);
          if (found === null) return false;
          names.forEach((name, at) => { values[name] = found[at + 1]!; });
          return true;
        });
        const preferred = best === undefined || literals > best.literals || literals === best.literals && best.entry.deprecated !== undefined && entry.deprecated === undefined;
        if (fits && preferred) best = { entry, values, literals };
      }
      const operation = best === undefined ? undefined : describe(best.entry.id);
      return best === undefined || operation === undefined ? undefined : { operation, values: best.values };
    },
  };
}
