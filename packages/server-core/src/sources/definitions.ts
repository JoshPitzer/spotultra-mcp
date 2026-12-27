import { interleave } from "../shared/interleave.js";
import { shared } from "../shared/config.js";
import { rowsOf, type JsonObject } from "../shared/json.js";
import { acquireSource } from "./acquire.js";
import { sourcesConfig } from "./config.js";
import { KEYS, shapeViolations } from "./shape.js";

export interface ItemDefinition {
  readonly parts: readonly JsonObject[];
  readonly rules: JsonObject;
  readonly contents: Readonly<Record<string, JsonObject>>;
}

export interface ItemDefinitionFailure {
  readonly problem: string;
}

interface StatedDocument {
  readonly stated: JsonObject;
}

type DefinitionReader = (relativePath: string, maxBytes: number) => Promise<string>;

const { definitions, errors, layout, shape } = sourcesConfig;
const definitionDocument = { name: shape.documents.definition, shape: shape.root_shapes.definition };
const partDocument = { name: shape.documents.described_part, shape: shape.root_shapes.described_part };

async function readDocument(read: DefinitionReader, id: number, segments: readonly string[], expected: typeof definitionDocument): Promise<StatedDocument | ItemDefinitionFailure> {
  const file = [shared.corpus.item_definitions, String(id), ...segments].join(shared.paths.separator);
  const failure = (parts: readonly string[], ...details: readonly string[]): ItemDefinitionFailure => ({ problem: interleave(parts, [file, ...details]) });
  const acquired = await acquireSource(read, file, definitions.max_bytes);
  if (acquired.kind === "missing") return failure(errors.definition.missing);
  if (acquired.kind === "unreadable") return failure(acquired.content === undefined ? errors.definition.unreadable : errors.definition.not_json);
  const violations = shapeViolations(acquired.value, expected.shape, layout.max_violations_per_file);
  if (violations.length) return failure(errors.definition.shape, violations.join(errors.violations.separator));
  const { [KEYS.document]: document, [KEYS.id]: named, ...stated } = acquired.value as JsonObject;
  return document === expected.name && named === id ? { stated } : failure(errors.definition.identity);
}

export async function readItemDefinition(read: DefinitionReader, id: number): Promise<ItemDefinition | ItemDefinitionFailure> {
  const definition = await readDocument(read, id, [shared.corpus.item_definition], definitionDocument);
  if ("problem" in definition) return definition;
  const { [KEYS.parts]: listed, ...rules } = definition.stated;
  const parts = rowsOf(listed);
  const described = parts.filter((part) => part[KEYS.described] === true).map((part) => String(part[KEYS.path]));
  const documents = await Promise.all(described.map(async (path) => ({ path, document: await readDocument(read, id, [shared.corpus.item_parts, path], partDocument) })));
  const problems = documents.flatMap(({ document }) => "problem" in document ? [document.problem] : []);
  if (problems.length) return Object.freeze({ problem: problems.join(errors.violations.separator) });
  const contents = Object.fromEntries(documents.flatMap(({ path, document }) => "stated" in document ? [[path, document.stated] as const] : []));
  return Object.freeze({ parts: parts.map(({ [KEYS.described]: _described, ...part }) => part), rules, contents });
}
