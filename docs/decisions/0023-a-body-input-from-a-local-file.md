# A body input filled from a local file

Status: implemented with offline tests only. Decided by the architect session on the owner's behalf (analysis finding A-12, owner question D-2).

Date: 2026-11-16.

## Problem

A body input was filled from the call's `input` or from a saved response and from nowhere else. A definition larger than a client can pass in one call (about 32 KB) could therefore not be created from scratch at all. The tenant setup had to build one inside a helper notebook.

## Decision

1. **A file reference fills a text of a body input.** `operation_compose` takes `from_file`, keyed by body slot key. Each entry is that input's value, in which a text is given as `{"file": "<path>"}`. A plan answer for a body input the person writes takes `file` in place of `value`, where the question's `answer_forms` offers it; the person must have named the file in their words.
2. **Only files inside the user's `spotultra-data` folder are read.** The path is relative to that folder, or absolute inside it. The server resolves the folder and the file to their real paths and requires the file to lie inside the folder, so a parent folder (`..`) or a symbolic link that leads outside is refused, with a readable reason. A folder, a missing file and a file over `max_bytes` are refused too. The application passes its data folder to the server as `files_root`; without one, every reference is refused.
3. **The server encodes the content as the input's contract asks.** Base64 where the same object says so (`payloadType: InlineBase64`), where the input's format is `byte` or `binary`, or for a binary body root; otherwise the file must be valid UTF-8 text and is sent as it is. The rule is data in `config/execution/files.json`.
4. **The content is never returned.** The request shown for review, the confirmation of a run and every later reply show the text as `{file, bytes, sha256, file_bytes, file_sha256}`: the path inside the data folder, the size and SHA-256 of the text as sent, and the size and SHA-256 of the file itself, which the person can compare with the file on disk. This holds for a short file as well, unlike a short text in `input`.
5. **Everything else is unchanged.** The request-body limit applies, the composed request is bound by its digest, and a write waits for the person's agreement.

## Why it is limited to the data folder

It is a new way for content on the machine to reach Microsoft at a model's request. The data folder is the one place the user set up for this product, it already holds what the server saves, and a person can see what is in it. A file anywhere else has to be copied there first, which is a deliberate act by the person.

## Alternatives considered

- **Any path the account can read.** Refused: a model could be led to send a key file or a document.
- **Uploading in pieces.** Fabric's create takes the definition in one request.

## Consequences

- New port `OperationFileReader` and `files` on the executor input; `src/storage/local.ts` implements it. Settings in `config/storage/local.json` (`max_bytes`, `max_path_length`) and texts in `config/storage/errors.json` and `config/execution/files.json`.
- New refusal code `file_reference_invalid`.
- A binding of kind `file` in a plan, part of the plan's digest through the answers.
