# Supplemental operation wire policies

`packages/server-core/config/wire-policies.json` supplies wire details for the preserved schema-3 contracts. `server-core`'s assembly (`src/assembly/executor.ts`) attaches each policy by canonical provider and operation ID. `source_contract_sha256` records the SHA-256 of the source contract used as evidence for the policy. The resolver checks the current contract against the catalog snapshot's digest. Policy attachment uses the operation ID even when the installed contract has a different source hash.

The supplemental file covers four XML request bodies, eight XML response declarations, seven binary request bodies, fifty-nine hierarchical path parameters, four array-valued query parameters, and one continuation rule. Overlap produces sixty-nine operation entries. These are wire-policy entries, not the operation inventory or an execution allowlist.

The continuation rule is `continuation_token_only_body` on `fabric/14` ([Catalog Search](https://learn.microsoft.com/en-us/rest/api/fabric/core/catalog/search)): each follow-up page request sends a body holding only the continuation token, not the original request body.

## XML structure

| Operation | Request root | Response root | Wrapped arrays |
| --- | --- | --- | --- |
| `onelake/2` | — | `BlockList` | `CommittedBlocks` and `UncommittedBlocks` contain `Block` children |
| `onelake/4` | — | `PageList` | `PageRange` and `ClearRange` repeat directly |
| `onelake/5` | — | `Tags` | `TagSet` contains `Tag` children |
| `onelake/7` | — | No HEAD entity | The preserved source describes `SignedIdentifiers`; headers remain applicable |
| `onelake/11` | `QueryRequest` | Opaque binary artifact | Arrow `Schema` contains `Field` children |
| `onelake/12` | `KeyInfo` | `UserDelegationKey` | — |
| `onelake/23` | `BlockList` | — | `Committed`, `Uncommitted`, and `Latest` repeat directly |
| `onelake/40` | `Tags` | — | `TagSet` contains `Tag` children |
| `onelake/73` | — | `EnumerationResults` | `Blob` and `BlobPrefix` repeat directly under `Blobs`; `Blobs.Blob.Tags.TagSet` contains `Tag` children; the blob name is the text of `Name` |
| `onelake/83` | — | `EnumerationResults` | `Containers` contains `Container` children |
| `onelake/85` | — | `EnumerationResults` | `Blobs.Blob.Tags.TagSet` contains `Tag` children; the blob name is the text of `Name` |

The request roots and layouts are supported by Microsoft's [Query Blob Contents](https://learn.microsoft.com/en-us/rest/api/storageservices/query-blob-contents), [Get User Delegation Key](https://learn.microsoft.com/en-us/rest/api/storageservices/get-user-delegation-key), [Put Block List](https://learn.microsoft.com/en-us/rest/api/storageservices/put-block-list), and [Set Blob Tags](https://learn.microsoft.com/en-us/rest/api/storageservices/set-blob-tags) references. The response layouts are supported by [Get Block List](https://learn.microsoft.com/en-us/rest/api/storageservices/get-block-list), [Get Page Ranges](https://learn.microsoft.com/en-us/rest/api/storageservices/get-page-ranges), [Get Blob Tags](https://learn.microsoft.com/en-us/rest/api/storageservices/get-blob-tags), [Get Container ACL](https://learn.microsoft.com/en-us/rest/api/storageservices/get-container-acl), [List Containers](https://learn.microsoft.com/en-us/rest/api/storageservices/list-containers2), and [List Blobs](https://learn.microsoft.com/en-us/rest/api/storageservices/list-blobs).

Array-path keys start at the body property, excluding the XML document root. A present mapping supplies the repeated child name inside a wrapper named by the property. Without a mapping, array elements repeat the property itself. XML text and attributes are handled by the generic transport modules; operation data supplies names and layout.

A response is read against the contract's members by one rule for every operation (`server-core`'s `src/execution/xml.ts`):

- A member with a dotted name (`Blobs.Blob`, `Properties.Content-Length`) is read from the nested elements of those names, and returned nested.
- A scalar member with no element of its name is read from the attribute of that name on the element that holds it (`ServiceEndpoint` on the root, `Encoded` on `Name`).
- A member listed in `response_xml_text` is the text of the element that holds it (`Blobs.Blob.Name.content` is the text of `Name`).
- An array member that is always present and has no element is an empty list.

An element or attribute the contract does not declare is left out.

## Binary requests

The MCP represents binary input as canonical Base64; the HTTP request contains decoded bytes. This is an explicit product interface policy. The service references establish binary request content; they do not prescribe the MCP representation.

| Operations | Service request |
| --- | --- |
| `onelake/15` | [Put Blob](https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob) content |
| `onelake/19` | [Put Block](https://learn.microsoft.com/en-us/rest/api/storageservices/put-block) content |
| `onelake/21` | [Append Block](https://learn.microsoft.com/en-us/rest/api/storageservices/append-block) content |
| `onelake/36` | [Put Page](https://learn.microsoft.com/en-us/rest/api/storageservices/put-page) content |
| `onelake/49` | [Path Update](https://learn.microsoft.com/en-us/rest/api/storageservices/datalakestoragegen2/path/update) append content |
| `onelake/50`, `onelake/51` | No entity for flush and set-properties actions |

Each policy's `binary_max_bytes` caps the decoded bytes, both for Base64 content given in the call (`server-core`'s `src/requests/binary.ts`) and for a file sent by reference (`src/execution/executor/files.ts`): 5,000 MiB for `onelake/15`, 4,000 MiB for `onelake/19`, 100 MiB for `onelake/21` and 4 MiB for `onelake/36`. `onelake/49` sets no cap. The file's `policy_notes.binary_limits` records these as the sizes Microsoft documents for each operation. The two absent-entity actions have an exact zero-byte constraint and suppress the body input slot despite the shared source contract's binary-root requirement. The transport computes content length from the actual entity.

## Paths and query arrays

The fifty-five Storage operations with an `itemRelativePath` parameter preserve its directory separators while encoding individual segments. The [OneLake URI examples](https://learn.microsoft.com/en-us/fabric/onelake/onelake-access-api) explicitly include a path and filename below the workspace and item. Other identity parameters remain individual encoded components.

The four preserved Iceberg operations with a `prefix` parameter also preserve its hierarchy separators. Microsoft's [Iceberg samples](https://learn.microsoft.com/en-us/fabric/onelake/table-apis/iceberg-table-apis-get-started) establish that the configuration response supplies this value and that it commonly contains the workspace and item separated by a slash. Code must use the returned value. This policy does not construct a prefix from guessed identities or split a namespace into additional levels.

The [scope-discovery reference](https://learn.microsoft.com/en-us/rest/api/fabric/mirroredcatalog/discovery/list-scopes%28beta%29) and [table-discovery reference](https://learn.microsoft.com/en-us/rest/api/fabric/mirroredcatalog/discovery/list-tables%28beta%29) explicitly prescribe repeated `parent` and `scope` query keys in hierarchy order. The [list-items reference](https://learn.microsoft.com/en-us/rest/api/fabric/core/items/list-items) and [get-item reference](https://learn.microsoft.com/en-us/rest/api/fabric/core/items/get-item) prescribe a comma-separated `include` value. The maintained policies record those four serializations. The preserved table-discovery contract's nonempty-scope requirement remains in force: its evidence records a concrete service refusal for an empty scope, despite a contradictory root-namespace sentence in the current documentation.

## Preserved source disagreements

The Query operation's original contract declares status 200 and an octet-stream artifact. The current Microsoft reference documents status 202 and Avro binary streaming. The overlay admits that documented alternative through the declared binary variant, preserves the actual HTTP status and media type, and stores an opaque artifact. Successful transfer does not certify the embedded query messages or their application-level outcome. The shared query schema also exposes Arrow configuration under input; the current prose documents Arrow output. Both the raw source and this qualification remain visible.

The Path Update source reuses binary-body and recursive-ACL response declarations across actions. Microsoft's reference limits request content to append, documents append status 202, and limits the response entity to recursive ACL updates. The overlay therefore removes request entities for flush and set-properties, removes response-entity projection for these selected actions, and admits append's documented status while retaining the actual status in evidence.

The [Path Read](https://learn.microsoft.com/en-us/rest/api/storageservices/datalakestoragegen2/path/read) source (`onelake/43`) declares status 200 only. Its policy's `response_status_aliases` reads status 206 as the contract's 200 variant (`src/execution/lifecycle.ts`), and the reply's `http_status` keeps the observed status.

The HEAD container-ACL source declares an XML response entity. HEAD has no entity; execution retains response headers and reports no body. The source declaration is preserved as a discrepancy.

[OneLake API parity](https://learn.microsoft.com/en-us/fabric/onelake/onelake-api-parity) establishes Storage API compatibility and its restrictions; [OneLake access](https://learn.microsoft.com/en-us/fabric/onelake/onelake-access-api) documents the general OneLake endpoint and Storage token audience. The referenced pages were inspected on 2026-11-12. These are source and wire-shape checks; no live Microsoft request was performed.
