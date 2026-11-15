The REST operations server can do only what this installation's operations corpus describes. Setup installed the corpus from its git repository into `spotultra-data/_operations`. It changes only when it is updated on request; the server never contacts the repository by itself.

Check for an update when `corpus.next_step` in `spotultra_status` says a check is due or an update was found, when the user asks whether the operations are current, or when an operation the user expects is not found by a search.

1. Run `{program} corpus check`. It asks the repository whether it has a newer commit and previews what that commit would change; it changes nothing the server reads.
   - `up_to_date`: nothing to do.
   - `update_available` with `applicable` true: tell the user what the update would change, in the words of its message (operations added, removed and changed, and whether the value-source schema changes), and ask whether to apply it now.
   - `update_available` with `applicable` false: tell the user why it cannot be applied. For `schema_unsupported`, this Spotultra MCP build cannot read that corpus: Spotultra MCP itself must be updated first, so do not try to update the corpus. For `local_changes` or `local_commits`, the installed copy was changed by hand; nothing is ever discarded, so the user decides what to do with those changes.
   - A failure: give the user the message. The installed corpus stays in use.
2. Only when the user agrees, run `{program} corpus update`. Never update without telling the user first: an update changes what this server can do.
3. Relay the result: from which commit to which, and what changed. The server keeps using the old corpus until the MCP client is restarted, so tell the user to restart it or start a new session. When the update was refused or failed, its message says why, and the previous corpus stays in use.
