import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { catalogConfig } from "./config.js";
import type { OperationReference } from "./indexes.js";
import { parseMarkdown, searchTermsOf, summaryOf } from "./markdown.js";
import { corpusFile, decodeText, readCorpusBytes } from "./reader.js";
import type { CatalogEffect, CatalogEntry } from "./types.js";

const { derivation, markdown } = catalogConfig;
const layout = shared.corpus;
const readMethods: readonly string[] = [shared.http.methods.get, shared.http.methods.head];

interface ContractHead {
  readonly plane: string;
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  readonly host: string;
  readonly execution_identity: string;
  readonly effect?: CatalogEffect;
}

function effectOf(contract: ContractHead): CatalogEffect {
  return contract.effect === "read" || readMethods.includes(contract.method) ? "read" : "write";
}

function fixedQuery(path: string | undefined): Record<string, string> {
  const query = path?.split(shared.paths.query_delimiter)[1];
  return query === undefined ? {} : Object.fromEntries(new URLSearchParams(query));
}

export async function deriveEntry(root: string, reference: OperationReference): Promise<CatalogEntry> {
  const id = corpusFile(reference.provider, reference.reference_id);
  const file = (name: string): string => corpusFile(layout.dataset_directory, id, name);
  const contract_path = file(layout.documents.contract);
  const [contractBytes, overview, terms] = await Promise.all([
    readCorpusBytes(root, contract_path), readCorpusBytes(root, file(layout.documents.what_it_does)), readCorpusBytes(root, file(layout.documents.search_terms)),
  ]);
  const contract = JSON.parse(decodeText(contractBytes)) as ContractHead;
  const description = parseMarkdown(decodeText(overview));
  const capability = description.fields[markdown.keys.capability] ?? "";
  const [domain = "", area = "", action = ""] = capability.split(derivation.capability_separator);
  return {
    id, provider: reference.provider, plane: contract.plane, reference_id: reference.reference_id,
    domain, area, action, capability,
    operation: contract.operation, method: contract.method, path: contract.path, host: contract.host,
    effect: effectOf(contract), execution_identity: contract.execution_identity,
    contract_path, contract_sha256: digestHex(contractBytes),
    fixed_query: fixedQuery(description.fields[markdown.keys.path]),
    summary: summaryOf(description),
    search_terms: searchTermsOf(parseMarkdown(decodeText(terms))),
    documents: Object.fromEntries(Object.entries(layout.documents).map(([kind, name]) => [kind, file(name)])),
  };
}
