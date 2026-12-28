import { validSelector } from "../contracts/schema/selector.js";
import { ApiOperationsError } from "../shared/errors.js";
import { contractsConfig } from "../contracts/config.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { catalogConfig } from "./config.js";
import type { OperationReference } from "./indexes.js";
import { parseMarkdown, summaryOf } from "./markdown.js";
import { corpusFile, decodeText, readCorpusBytes } from "./reader.js";
import type { CatalogEffect, CatalogEntry, FixedQueryValue } from "./types.js";

const { derivation, markdown } = catalogConfig;
const effects = catalogConfig.effects as { readonly [K in CatalogEffect]: K };
const contractKeys = contractsConfig.keys as { readonly [K in keyof typeof contractsConfig.keys]: K };
const layout = shared.corpus;
const readMethods: readonly string[] = [shared.http.methods.get, shared.http.methods.head];

interface ContractHead {
  readonly selector?: unknown;
  readonly response?: { readonly variants?: readonly { readonly lifecycle?: { readonly kind?: string; readonly result_status?: number } }[] };
  readonly plane: string;
  readonly operation: string;
  readonly method: string;
  readonly path: string;
  readonly host: string;
  readonly execution_identity: string;
  readonly effect?: CatalogEffect;
  readonly query_parameters?: { readonly members?: readonly { readonly name: string; readonly type: string }[] };
}

function effectOf(contract: ContractHead): CatalogEffect {
  return contract[contractKeys.effect] === contractsConfig.grammar.read_effect || readMethods.includes(contract[contractKeys.method]) ? effects.read : effects.write;
}

const memberTypes = shared.contract.member_types;
const fixedQueryReaders = new Map<string, (text: string) => FixedQueryValue>([
  [memberTypes.boolean, (text) => text === shared.text.true_text],
  [memberTypes.integer, Number],
  [memberTypes.number, Number],
]);

function fixedQuery(path: string | undefined, contract: ContractHead): Record<string, FixedQueryValue> {
  const query = path?.split(shared.paths.query_delimiter)[1];
  if (query === undefined) return {};
  const types = new Map((contract[contractKeys.query_parameters]?.[contractKeys.members] ?? []).map((member) => [member[contractKeys.name], member[contractKeys.type]]));
  return Object.fromEntries([...new URLSearchParams(query)].map(([name, text]) => [name, (fixedQueryReaders.get(types.get(name) ?? "") ?? String)(text)]));
}

export async function deriveEntry(root: string, reference: OperationReference): Promise<CatalogEntry> {
  const id = corpusFile(reference.provider, reference.reference_id);
  const file = (name: string): string => corpusFile(id, name);
  const contract_path = file(layout.documents.contract);
  const [contractBytes, overview] = await Promise.all([readCorpusBytes(root, contract_path), readCorpusBytes(root, file(layout.documents.what_it_does))]);
  const contract = JSON.parse(decodeText(contractBytes)) as ContractHead;
  const selector = contract[contractKeys.selector];
  if (selector !== undefined && !validSelector(selector)) {
    const error = catalogConfig.errors.selector_invalid;
    throw new ApiOperationsError(error.code, error.message_parts.join(contract_path));
  }
  const variants = contract.response?.variants;
  const tracking = Array.isArray(variants) ? variants.find(v => v?.lifecycle?.kind === contractsConfig.grammar.lifecycle_kinds.fabric_core_lro)?.lifecycle : undefined;
  const description = parseMarkdown(decodeText(overview));
  const capability = description.fields[markdown.keys.capability] ?? "";
  const note = description.fields[markdown.keys.note];
  const [domain = "", area = "", action = ""] = capability.split(derivation.capability_separator);
  return {
    id, provider: reference.provider, plane: contract[contractKeys.plane], reference_id: reference.reference_id,
    domain, area, action, capability,
    operation: contract[contractKeys.operation], method: contract[contractKeys.method], path: contract[contractKeys.path], host: contract[contractKeys.host],
    effect: effectOf(contract), execution_identity: contract[contractKeys.execution_identity],
    ...(tracking ? { long_running: { result_status: tracking.result_status } } : {}),
    ...(Object.hasOwn(contract, contractKeys.lifecycle_tracking) ? { lifecycle_tracking: true } : {}),
    contract_path, contract_sha256: digestHex(contractBytes),
    fixed_query: fixedQuery(description.fields[markdown.keys.path], contract),
    summary: summaryOf(description), ...(note === undefined ? {} : { note }),
    documents: Object.fromEntries(Object.entries(layout.documents).map(([kind, name]) => [kind, file(name)])),
    ...(selector === undefined ? {} : { selector }),
  };
}
