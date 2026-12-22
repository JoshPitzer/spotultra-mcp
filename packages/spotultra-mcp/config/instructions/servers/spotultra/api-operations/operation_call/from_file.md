Fills a body slot from files, read where they are. Write the slot's whole value as in `input`, with `{"file":"<path>"}` in place of each string to read from a file, at any depth.

```json
{"id":"fabric/509","input":{"path:workspaceId":"<workspace id>","body:displayName":"Loader","body:definition.format":"ipynb"},"from_file":{"body:definition.parts":[{"path":"notebook-content.ipynb","payload":{"file":"loader.ipynb"},"payloadType":"InlineBase64"}]}}
```

- A file always becomes a string.
- Where the operation takes base64 (e.g. `payloadType` `InlineBase64`), point at the original file: its bytes are encoded for you. Otherwise its UTF-8 text is sent as is.
- Path: the file's full path. A relative path is looked up in the default folder, `files_to_send`.
- Body slots only.
- Error `file_reference_invalid`: nothing was sent; `error.message` names the path and why it was not read.
