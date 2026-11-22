# A body input filled from a local file

Status: implemented with offline tests only. Decided by the architect session on the owner's behalf (analysis finding A-12, owner question D-2).

Date: 2026-11-16.

## Problem

A body input was filled from the call's `input` or from a saved response and from nowhere else. A definition larger than a client can pass in one call (about 32 KB) could therefore not be created from scratch at all. The tenant setup had to build one inside a helper notebook.

## Decision

1. **A file reference fills a text of a body input.** `operation_compose` takes `from_file`, keyed by body slot key. Each entry is that input's value, in which a text is given as `{"file": "<path>"}`. A plan answer for a body input the person writes takes `file` in place of `value`, where the question's `answer_forms` offers it; the person must have named the file in their words.
2. **Only files inside one folder of their own are read**: `files` inside the user's `spotultra-data` folder, named by `data.files_directory` in `runtime.json`, created by setup and shown by `spotultra_status` as `files_to_send`. Everything else under `spotultra-data` is refused: the installed corpus, the user folder with the server definitions, and the downloads (a saved response is reached by its handle instead). Nothing removes a file from the folder; it stays until the user removes it. The path is relative to that folder, or absolute inside it. The server resolves the folder and the file to their real paths and requires the file to lie inside the folder, so a parent folder (`..`) or a symbolic link that leads outside is refused, with a readable reason. A folder and a missing file are refused too. The application passes that folder to the server as `files_root`; when it does not exist, every reference is refused with the instruction to run setup again.
3. **The server writes the content as the corpus says for the input.** Base64 where the input's value-source record says a sibling states it (`encoded: {as, when: {member, values}}`, derived by the corpus for every text input with such a sibling: `payload` beside `payloadType: InlineBase64`), where the contract gives the input the format `byte` or `binary`, or for a binary body root; otherwise the file must be valid UTF-8 text and is sent as it is. No field name is in the server's configuration. When the value sources of the operation are unavailable, a file for a text input is refused, because its encoding is not known.
4. **The content is never returned.** The request shown for review, the confirmation of a run and every later reply show the text as `{file, bytes, sha256, file_bytes, file_sha256}`: the path inside the folder for files to send, the size and SHA-256 of the text as sent, and the size and SHA-256 of the file itself, which the person can compare with the file on disk. This holds for a short file as well, unlike a short text in `input`.
5. **Everything else is unchanged.** The composed request is bound by its digest, and a write waits for the person's agreement. The size of a file is bounded as "A file is streamed from disk" says, not by the request-body limit.

## A file is streamed from disk

A file given by reference is never read whole into memory. This holds for every place a file's content goes: the whole body of the OneLake writes (`BlockBlob_Upload`, `BlockBlob_StageBlock`, `AppendBlob_AppendBlock`, `PageBlob_UploadPages`, `Path_Update` with `action=append`) and of the Fabric uploads the corpus declares with `inline_binary` or `inline_multipart_file`, and a text of a JSON or XML body (a definition part, for example).

- **The file reader finds a file and hands out its content in pieces.** The port is `find` (the checks of point 2, and the size from the file system) and `chunks` (a stream of at most `chunk_bytes`, `config/storage/local.json`). Nothing in the port returns a whole file.
- **Composition reads the file once, as a stream, for the review.** It computes the file's SHA-256, the SHA-256 and size of the content as written (base64 text, or the text itself), and the number of bytes the content takes in the request. A text input is checked to be UTF-8 in the same pass. The value in the request is a random token in place of the content, and the review shows `{file, bytes, sha256, file_bytes, file_sha256}` for it. For a body that is the file's bytes, `bytes` and `sha256` are the file's own.
- **The composed body is a list of parts**: bytes held in memory (the JSON around a text, the multipart frame) and files (`StreamedBody`, `src/requests/types.ts`; assembled in `src/execution/content.ts`). `Content-Length` is the sum, stated in the review and sent, as the Storage operations require. The ticket holds the parts, so a run that waits for its confirmation holds no file content.
- **The transport streams the parts when the request is sent.** A file is written as its part says: as its bytes, as base64, or as text escaped for JSON or for XML. One request carries one file whole; no operation's documented calls are replaced or split.
- **A file that changed since the review is not sent.** Its size is compared before the request starts (`file_changed`, nothing attempted). While it is sent its SHA-256 is computed again and the last piece is held back until it matches; when it does not, the request is ended short of its `Content-Length`, so the service cannot complete it (`file_changed`, one request attempted).
- **No time limit applies to a request that streams a file**: it ends when the service answers, when the caller cancels or when the application shuts down ([0027](0027-time-limits-removed.md)).
- **A plan offers `file` for an input whose contract takes a file's bytes** (`fileBytes` in the form: format `byte` or `binary`, not a credential, not the multipart form, whose input is an object), as well as for free text. A file anywhere under a binary body is written as its bytes, so the `data` field of the multipart form takes a file reference too.

### The largest file

Spotultra sets no size of its own on a file it streams. Where Microsoft documents a size for the request, that size governs; where it documents none, the service decides, and its refusal is returned as any service error is, with the HTTP status and Microsoft's code and message.

A documented size is checked against the file system's size before the file is read: a file over it is refused with `file_too_large` and `{slot, file, bytes, limit}`. In a run every write is composed before the confirmation, so one such file stops the run with nothing sent. The documented size is, in this order:

1. the `max_decoded_bytes` the operation's contract declares, which the corpus takes from Microsoft's spec: 2 MB for the Airflow job file, 100 MB for the two custom-library uploads, none for the import of external libraries;
2. `binary_max_bytes` in `config/wire-policies.json`: the largest request content Microsoft documents for the operation on the page named first in its evidence. 5,000 MiB for Put Blob, 4,000 MiB for Put Block, 100 MiB for Append Block, 4 MiB for a Put Page update.

No size is documented, and none is applied, for `Path_Update` with `action=append`, for the import of external libraries, and for a text of a JSON or XML body.

`limits.requests.max_body_bytes` and `limits.request_max_bytes` bound only what is held in memory: content given in the call, and the parts of a body around a file. Content given in the call for a binary body over the smaller of that limit and the documented size is refused with `request_binary_limit` and a violation that names the size and the limit. Base64 given in the call is checked by decoding and encoding again, not by a pattern, so the check holds at any length.

Not done: sending one file in several requests (staged blocks with a block list, or several appends and a flush, for a file over the size one request takes); a body the service wants an ETag written into cannot hold a file.

## A set of files

Several files are sent in one run the way several records are: as the plan's set ([0008](0008-planned-operation-chains.md)), with one item for each file. Nothing else was added beside the set.

- **The answer.** An input of a goal operation that takes a file, and is not inside a list, takes `set` with `{folder}` or `{files: [...]}` (the question offers `set_of_files`). The person must have named the folder or each file. A plan has one such set and no other set beside it.
- **The records.** The run asks the file reader for the files: `list` walks the folder and the folders under it (regular files only; a link is not followed), `find` takes each named file. The same checks apply as for one file. Each file is a record `{path, name, folder, bytes}`, in the order of its path; its identity and its name are its path.
- **The other inputs.** An input of the same operation takes a member of each record with `from_record`, as for a set of records, so the place a file is written to comes from its own path. Nothing joins a member with other text: a prefix cannot be put before a path.
- **The run.** One item for each file, each composed before the confirmation, so every file is read once for its SHA-256 and a file over a documented size stops the run before anything is sent. The confirmation lists every file under `files` as `{file, bytes, sha256}`, beside the first requests shown in full. Sending, refusals, the second digest that carries on past failures, uncertain outcomes, pauses and `max_set_size` are those of every set.
- **Stops.** A named file that is missing, or a folder that is missing or outside the folder for files to send, stops the run with `files_unavailable`; a folder without files stops a writing run with `empty_set`.

Not done: a set of files for a text inside a list (a definition part), a second set beside it, and the create, append and flush of the Data Lake calls as one set, because the corpus gives `position` as a value from the run.

## Why it is limited to one folder

It is a new way for content on the machine to reach Microsoft at a model's request. The first build read anything under `spotultra-data`, which also holds the installed corpus and the user's server definitions, and testers created folders of their own in the data root. One folder that holds nothing else makes the rule plain: what is in it may be sent, and nothing else may. A file anywhere else has to be copied there first, which is a deliberate act by the person.

## Alternatives considered

- **Any path the account can read.** Refused: a model could be led to send a key file or a document.
- **Uploading in pieces.** Fabric's create takes the definition in one request.

## Consequences

- New port `OperationFileReader` and `files` on the executor input; `src/storage/local.ts` implements it. Settings in `config/storage/local.json` (`chunk_bytes`, `max_path_length`) and texts in `config/storage/errors.json` and `config/execution/files.json`.
- New refusal code `file_reference_invalid`.
- A binding of kind `file` in a plan, part of the plan's digest through the answers.

Corrected on 2026-11-21: the 30-second limit on one request to the tenant was removed ([0027](0027-time-limits-removed.md)); the statement above that described it was changed to match. For the `cli` server, the payload folder of a deploy takes the place of the folder for files to send ([0026](0026-cli-server.md)).
