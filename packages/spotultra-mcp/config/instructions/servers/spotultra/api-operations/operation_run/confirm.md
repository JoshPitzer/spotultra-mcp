Sends the pending writes when `status` is `needs_confirmation` and the person approved them.

```json
{"run_id":"<run_id>","confirm":"<confirmation.digest>"}
```

- Before asking: show the person `confirmation.writes` (every request, its URL and body), paging `read {"confirmation":true}` to the end when there are more, and `confirmation.failure_question` when present. Tell the person which values in `confirmation.defaulted` were filled by default.
- `confirmation.digest`: send, stopping at the first record that fails.
- `confirmation.skip_failures.digest`: send, passing over records that fail. Only if the person said so.
- A later stage (a write that needs what an earlier write returned) stops for its own confirmation.
- A lost confirm call: send `wait`, not `confirm` again.
- Error `confirmation_mismatch`: the digest is not the pending one, or the run was discarded. Read the current confirmation; after a discard, start a new run.
