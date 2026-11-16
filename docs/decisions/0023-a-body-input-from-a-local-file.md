# A body input filled from a local file

Status: implemented with offline tests only. Decided by the architect session on the owner's behalf (analysis finding A-12, owner question D-2).

Date: 2026-11-16.

## Problem

A body input was filled from the call's `input` or from a saved response and from nowhere else. A definition larger than a client can pass in one call (about 32 KB) could therefore not be created from scratch at all. The tenant setup had to build one inside a helper notebook.

## Decision

1. **A file reference fills a text of a body input.** `operation_compose` takes `from_file`, keyed by body slot key. Each entry is that input's value, in which a text is given as `{"file": "<path>"}`. A plan answer for a body input the person writes takes `file` in place of `value`, where the question's `answer_forms` offers it; the person must have named the file in their words.
2. **Only files inside one folder of their own are read**: `files` inside the user's `spotultra-data` folder, named by `data.files_directory` in `runtime.json`, created by setup and shown by `spotultra_status` as `files_to_send`. Everything else under `spotultra-data` is refused: the installed corpus, the user folder with the server definitions, and the downloads (a saved response is reached by its handle instead). Nothing removes a file from the folder; it stays until the user removes it. The path is relative to that folder, or absolute inside it. The server resolves the folder and the file to their real paths and requires the file to lie inside the folder, so a parent folder (`..`) or a symbolic link that leads outside is refused, with a readable reason. A folder, a missing file and a file over `max_bytes` are refused too. The application passes that folder to the server as `files_root`; when it does not exist, every reference is refused with the instruction to run setup again.
3. **The server writes the content as the corpus says for the input.** Base64 where the input's value-source record says a sibling states it (`encoded: {as, when: {member, values}}`, derived by the corpus for every text input with such a sibling: `payload` beside `payloadType: InlineBase64`), where the contract gives the input the format `byte` or `binary`, or for a binary body root; otherwise the file must be valid UTF-8 text and is sent as it is. No field name is in the server's configuration. When the value sources of the operation are unavailable, a file for a text input is refused, because its encoding is not known.
4. **The content is never returned.** The request shown for review, the confirmation of a run and every later reply show the text as `{file, bytes, sha256, file_bytes, file_sha256}`: the path inside the folder for files to send, the size and SHA-256 of the text as sent, and the size and SHA-256 of the file itself, which the person can compare with the file on disk. This holds for a short file as well, unlike a short text in `input`.
5. **Everything else is unchanged.** The request-body limit applies, the composed request is bound by its digest, and a write waits for the person's agreement.

## Why it is limited to one folder

It is a new way for content on the machine to reach Microsoft at a model's request. The first build read anything under `spotultra-data`, which also holds the installed corpus and the user's server definitions, and testers created folders of their own in the data root. One folder that holds nothing else makes the rule plain: what is in it may be sent, and nothing else may. A file anywhere else has to be copied there first, which is a deliberate act by the person.

## Alternatives considered

- **Any path the account can read.** Refused: a model could be led to send a key file or a document.
- **Uploading in pieces.** Fabric's create takes the definition in one request.

## Consequences

- New port `OperationFileReader` and `files` on the executor input; `src/storage/local.ts` implements it. Settings in `config/storage/local.json` (`max_bytes`, `max_path_length`) and texts in `config/storage/errors.json` and `config/execution/files.json`.
- New refusal code `file_reference_invalid`.
- A binding of kind `file` in a plan, part of the plan's digest through the answers.
