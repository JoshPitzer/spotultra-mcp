# Operation transport

The corpus owns operation-specific HTTP behavior. Each operation’s `operation-contract.json` contains its parameter types, request body, response variants and optional `transport` declaration. Update the corpus together with MCP. A running server checks the contract digest against its startup catalog, so restart the client after updating.

In `packages/server-core/src/contracts/transport/operation.ts`, the loader checks the declaration against the actual header, path, query, body and response descriptors. It rejects unknown keys, invalid XML names and incompatible controls. Request composition and response handling use the same immutable contract. To change a service rule, edit the corpus source and regenerate the contract.

## Paths, arrays and pagination

- A path marked `segments` preserves slashes and encodes each component. This covers `itemRelativePath` and the Iceberg `prefix` returned by the [configuration request](https://learn.microsoft.com/en-us/fabric/onelake/table-apis/iceberg-table-apis-get-started).
- `query_serialization` uses one comma-separated value or repeated query keys. [List Items](https://learn.microsoft.com/en-us/rest/api/fabric/core/items/list-items) and [Get Item](https://learn.microsoft.com/en-us/rest/api/fabric/core/items/get-item) use a comma-separated `include`.
- When `continuation_token_only_body` is true, follow-up [Catalog Search](https://learn.microsoft.com/en-us/rest/api/fabric/core/catalog/search) requests carry only the token.

## XML structure

| Operation | Request root | Response root | Wrapped arrays |
| --- | --- | --- | --- |
| `onelake/2` | — | `BlockList` | `CommittedBlocks` and `UncommittedBlocks` contain `Block` children |
| `onelake/11` | `QueryRequest` | Opaque binary artifact | Arrow `Schema` contains `Field` children |
| `onelake/12` | `KeyInfo` | `UserDelegationKey` | — |
| `onelake/23` | `BlockList` | — | `Committed`, `Uncommitted`, and `Latest` repeat directly |
| `onelake/73` | — | `EnumerationResults` | `Blob` and `BlobPrefix` repeat directly under `Blobs`; `Blobs.Blob.Tags.TagSet` contains `Tag` children; the blob name is the text of `Name` |
| `onelake/83` | — | `EnumerationResults` | `Containers` contains `Container` children |
| `onelake/85` | — | `EnumerationResults` | `Blobs.Blob.Tags.TagSet` contains `Tag` children; the blob name is the text of `Name` |

Array-path keys start at the body property, excluding the XML document root. A present mapping supplies the repeated child name inside a wrapper named by the property. Without a mapping, array elements repeat the property itself. XML text and attributes are handled by the generic transport modules; operation data supplies names and layout.

A response is read against the contract's members by one rule for every operation (`server-core`'s `src/execution/xml.ts`):

- A member with a dotted name (`Blobs.Blob`, `Properties.Content-Length`) is read from the nested elements of those names, and returned nested.
- A scalar member with no element of its name is read from the attribute of that name on the element that holds it (`ServiceEndpoint` on the root, `Encoded` on `Name`).
- A member listed in `response_xml_text` is the text of the element that holds it (`Blobs.Blob.Name.content` is the text of `Name`).
- An array member that is always present and has no element is an empty list.

An element or attribute the contract does not declare is left out.

## Uploads and metadata

The request body’s `inline_binary` declares Base64 input and the media type sent to the service. When present, `max_decoded_bytes` applies to both inline values and files. For Flush and Set Properties, the contract omits the request body and `zero_content_length` sends an explicit length of zero.

The `metadata_header` declaration names an object input. The composer validates each name and value, rejects case-insensitive collisions, and creates a separate HTTP header per entry. See [OneLake metadata and restore](../api-operations.md#onelake-metadata-and-restore).

## Response selection

The actual HTTP status selects its declared response variant. A [ranged read](https://learn.microsoft.com/en-us/rest/api/storageservices/datalakestoragegen2/path/read) uses 206 directly. [Query Blob Contents](https://learn.microsoft.com/en-us/rest/api/storageservices/query-blob-contents) can deliver a binary result on 200, 202 or 206. The selected variant supplies the allowed media types when enforcement is enabled. A completed download says only that the stream arrived. The stream can contain query errors.

[DFS Append](https://learn.microsoft.com/en-us/rest/api/storageservices/datalakestoragegen2/path/update) uses `accepted_untrackable` for 202. Flush is a separate request. For Append, Flush and Set Properties, `empty_response` preserves the response headers and discards any body on success.
