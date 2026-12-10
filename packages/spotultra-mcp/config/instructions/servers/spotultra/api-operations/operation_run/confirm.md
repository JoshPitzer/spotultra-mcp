When `status` is `needs_confirmation`. Show the user every write first: page `read {"confirmation":true}` to the end, and put `confirmation.failure_question` to them when present. After they approve, send one digest:

- `confirmation.digest`: send the writes; stop at the first record that fails.
- `confirmation.skip_failures.digest`: send the writes; keep going past records that fail.

```json
{"run_id":"<run_id>","confirm":"<confirmation.digest>"}
```
A later stage (a write that needs what an earlier write returned) stops for its own confirmation. If a confirm call is lost, send `{"run_id":"<run_id>","wait":true}`, not confirm again.
