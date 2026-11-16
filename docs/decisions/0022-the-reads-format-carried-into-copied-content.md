# The read's format carried into copied content

Status: implemented with offline tests only. The tenant probe the analysis asked for was not made (see "Open"). Extends [0017](0017-content-by-reference.md).

Date: 2026-11-16.

## Problem

Case 10 copied a notebook by reading its definition and creating a new item from it. A definition read takes an optional `format` (`ipynb` for a notebook). The response holds the parts in that format but often no `definition.format`, and the create takes `definition.format` to say what the parts are. The content pairing copied only what the read returned, so the format the person asked the read for was lost on the way to the create.

## Decision

1. **A content hand-over may carry inputs of the read's own request.** The corpus declares `carries` on a content hand-over: `{ input, from_producer }`, for example `body:definition.format` from `query_parameters:format`. It is derived where the read takes an optional query input and the content input declares a member of the same name directly under it, for the names in the corpus generator's `content.carried_options` setting.
2. **The run fills the member only when the copied value has none.** When the read returned no value for the member and the read was called with the option, the option's value is placed in a copy of the content. A value the read returned is never replaced, and nothing is added when the read was not asked for a format. The saved response is not changed.
3. **The person still sees it.** The confirmation shows the request body with the format in it, beside each part's path, size and SHA-256.
4. **The read's `format` stays an optional input that is not asked for.** Package 5's instructions say that it decides the form of the parts and when to state it.

## Open

The analysis asked for one probe first: create a notebook from `ipynb` parts with no `definition.format`, to learn whether Fabric refuses it. The request was composed for the case 10 target workspace, but this session's permission check refused the send, so nothing was created and the question is open. The declaration was built as the analysis describes for that case. If Fabric turns out to accept the create without the member, the carry is harmless: it states a format that is true of the parts.

## Alternatives considered

- **Asking the person for `definition.format` again.** It repeats a value they already gave for the read.
- **Copying the read's request wholesale.** A content entry binds nothing else on purpose: a copy may go to another workspace under another name.
