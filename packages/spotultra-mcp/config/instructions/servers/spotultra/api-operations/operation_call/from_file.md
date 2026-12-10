Fill a body slot from files the user placed in the files_to_send folder (spotultra_status shows it). Write the slot's whole value as in input, with `{"file":"<path>"}` in place of each string to read from a file, at any depth.

```json
{"body:content":{"file":"notes.txt"}}
{"body:definition.parts":[{"path":"model.bim","payload":{"file":"model.bim"},"payloadType":"InlineBase64"}]}
```

- A file always becomes a string, never an object or array.
- Where the operation takes base64 (e.g. payloadType InlineBase64), point at the original file; its bytes are encoded for you. Otherwise its UTF-8 text is sent as is.
- Path is relative to that folder, or absolute inside it.
- Body slots only.
