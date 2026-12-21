import { sourcesConfig } from "@spotultra/server-core";

const shape = sourcesConfig.shape;

export function rulesDocument() {
  const lines = ["rule"];
  return {
    document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
    choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
  };
}
