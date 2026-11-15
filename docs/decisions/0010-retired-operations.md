# Retired operations kept in the corpus

Status: accepted. Requested by the owner through the corpus review. The shape below was settled on the MCP side and adopted by the corpus. The owner chose to publish without a version gate, because the product has not been released and has no installed users to protect.

Date: 2026-11-14.

## Problem

Microsoft withdraws REST operations. The owner decided that a withdrawn operation must stay in the corpus. A client model may still know it from its training data. When it asks for one, it should learn the operation was retired and which operation replaces it, instead of finding nothing or calling an endpoint that no longer exists.

The order matters. Before this decision the MCP read only the keys of `index.json`, so any marker placed there would have been ignored and the stub served as live. A marker in a contract would have failed each operation at load, because contract versions are checked only then, never at install or update.

## Decision

1. **The marker lives in `index.json`, on the operation's entry**, as `retired`.
   - `removed_on`: required; a `YYYY-MM-DD` date, or `null` when unknown.
   - `evidence`: required; a non-blank string, shown as it is.
   - Exactly one of:
     - `replaced_by`: a non-empty list, without duplicates, of `{ "operation": "<plane>/<id>", "when"?: "<note>" }`;
     - `no_replacement`: `{ "reason": "<text>" }`.
   - Every object is closed. A replacement must be in the corpus, must not be retired and must not be the operation itself, so the MCP never follows a chain.

   The catalog reads `index.json` once, before any operation file. Retired status and the whole-inventory replacement check are decided in one place. The contract stays byte-identical, at version 3.0.
2. **No version change.** `index.json` stays at `1.0` and the value-source layer at `2.7`. The MCP reads `retired` on any index entry and does not check the index version. The corpus guarantees that retired operations have no value-source document and that no live value source names a retired operation; the MCP also refuses a plan that would go through one.
3. **What a retired folder keeps.**
   - It keeps:
     - its unchanged contract, which the catalog needs for plane, name, method, path, host and identity;
     - `what-it-does.md`, with `capability` and `path` unchanged and the retirement statement as the paragraph under "What it does";
     - `search-terms.md`, so search still finds the operation by the names a model may know;
     - its routing entry.
   - The value-source file is absent; it is ignored if present. The other files are not read.
4. **Behaviour.**
   - Search returns retired operations after the live ones, each marked `retired` with:
     - the replacements' IDs, names, summaries and `when`;
     - or `no_replacement`;
     - and a one-sentence `message`.
   - Hierarchy counts them separately (`retired_count`) and lists only live actions.
   - Describe returns the retirement instead of a contract, form and `operation_sha256`.
   - Form, compose, send, call, plan (as goal or as a lookup step) and the executor refuse them with `operation_retired`. The message names the replacement, and the details carry the record.
   - The value-source layer skips retired operations, so they are not counted as failures.
   - `corpus check` and `corpus update` previews count newly retired operations apart from changed ones.
5. **Validation.** A malformed record, or a missing or retired replacement, fails catalog build. An install or update of such a corpus is refused, and the user keeps the corpus they had.

## Alternatives

- **Signal stubs with index `1.1` and value sources `2.8`:** first proposed on the MCP side, so that every older build would refuse the corpus before installing it. The owner dropped it: with no released product there are no older installations to protect, and the gate added versioning before versioning exists.
- **A `retired` block in the contract:** rejected. It changes the contract shape, which older MCPs check only per operation at load, so the stub would install and then fail. It also mixes catalog status into the request contract.
- **A marker in the value-source document:** rejected. That layer can be degraded for an operation, and the operation would then be served as live.
- **A new per-operation or top-level file:** rejected. It would need adding to the install's sparse-checkout list, and older builds would never see it.

## Consequences

- `api-operations` validates `index.json` (`config/catalog/retired.json`). The shared error type gained optional details, which error results now carry.
- A build without this support reads a corpus with stubs without refusing it. It ignores `retired` and lists the 13 operations with cards that say they are retired. Forming or planning them fails, because their value-source and value-directory files are absent. Compose, send and call need only the contract and its digest, which search returns, so such a build can still send a request to an endpoint Microsoft no longer publishes. The owner accepted this for an unreleased product.
- Real stubs have not been read yet; the behaviour is covered by tests on fixture corpora.
