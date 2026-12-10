Fills a body slot from files in the `files_to_send` folder (`spotultra_status` shows it). Write the slot's whole value as in `input`, with `{"file":"<path>"}` in place of each string to read from a file, at any depth.

```json
{"id":"fabric/509","input":{"path:workspaceId":"<workspace id>","body:displayName":"Loader","body:definition.format":"ipynb"},"from_file":{"body:definition.parts":[{"path":"notebook-content.ipynb","payload":{"file":"loader.ipynb"},"payloadType":"InlineBase64"}]}}
```

- A file always becomes a string.
- Where the operation takes base64 (e.g. `payloadType` `InlineBase64`), point at the original file: its bytes are encoded for you. Otherwise its UTF-8 text is sent as is.
- Path relative to `files_to_send`, or absolute inside it.
- Body slots only.
- Error `file_reference_invalid`: nothing was sent; the file is not in `files_to_send`.
