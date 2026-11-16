# Content passed between operations by reference

Status: implemented at the owner's direction (case 10, parts A and B). Offline tests only; not run against a tenant.

Date: 2026-11-15.

## Problem

"Copy the Sales report from workspace A to workspace B" needs the definition `Items_GetItemDefinition` returns as the body of `Items_CreateItem`. The planner carried identities and single values between steps, never content. The only route was for the client model to read the whole definition and paste it into a second call. A reply is capped at 32 KB and a tool call's input at 256 KB, so a larger definition could not make the trip, and a smaller one passed through the conversation for no reason. The content was already on the machine: every final response is saved under `spotultra-data/downloads` and the reply carries an account-bound `result` handle for it.

A plan with the read and the create as goals was accepted before this change. It left the definition inputs out as optional, so a run would have created an item without its definition.

## Decision

### Part A: a body input may point at a saved response

1. `operation_compose` takes `from_result`, an object keyed by body slot key. Each entry is `{ result, path }`: a result handle and a response path of that saved response. `operation_send` is unchanged, because the composed body travels with the digest. A member the read did not return (a definition's `format`, most often) is given in `input` beside the references; the instructions' example shows that form.
2. The executor resolves each entry before composition (`referencedValues`, `src/execution/executor/stored.ts`). The handle is read through the result store, which returns nothing for another account or an expired handle (`result_unknown_or_expired`). The operation's contract must be unchanged since the read. The path must be a selectable response path of the saved variant, or the part of one before a member or `[]`; it holds no `[]`, and it must not hold or lie under credential material the server withholds. A slot named in both `input` and `from_result`, a slot that is not a body input, a path the response does not have and a value that is absent are refused with `result_reference_invalid` and a reason (`config/execution/references.json`).
3. The value then goes through the same composition as a pasted value: shape, allowed values, size and discriminator checks all apply, with no new code. A value that does not fit is refused with `compose_refused`; a value over the request limits is refused with the actual size and the limit. Nothing is trimmed or converted.
4. The review never shows the content. In the request returned for review, every text longer than `limits.requests.display_max_text_bytes` (`config/execution/settings.json`) is replaced by `{ bytes, sha256 }`, the size and SHA-256 of the text as it is sent. This is done for every composed request, by hand or in a run, in `composeBody`. The handle is not part of the review: the guard against repeating an uncertain write keys on a digest of the review, so the same content through two handles gives the same digest.

### Part B: a plan carries content between its goals

1. The corpus declares the pairs. A value-source file may carry `content`: `[{ input, handed_over_by: [{ operation, returns }] }]`, a top-level body input and the reads that return it whole. `config/sources/shape.json` holds the shape and the rules group `content`. The corpus derives an entry only for a read on the same record collection that returns every member the input declares; the MCP adds no pairing of its own.
2. The planner (`Planner.content`, `src/planning/build.ts`) uses an entry when exactly one of its reads is an earlier goal of the plan. It records one input for the whole body member (`g2/body:definition`), bound as a hand-over from that step, lists it under `proposed` with `content: { from, instead }`, and records none of the member inputs under it, so nothing asks for them and none is listed as optional.
3. The proposal gives way to the person. When any member under the input is answered, bound or part of an undecided choice, the entry is not used and the members are planned as before. The proposal's own ref takes no answer.
4. Two earlier goals that both return the content block the input, as two producers of an identity do.
5. The runner needed no new path. It already holds the producing step's parsed body; the hand-over reads the returned member from it, and `assemble` copies it into the slots under the input. A slot the read did not return is left out; a member the read returns beside the input's slots is not sent. A read that returns no such member stops the run with `handed_value_missing`. The write is composed through the same `composeBody`, so the confirmation shows size and SHA-256.
6. A content hand-over ties a later goal to a set the way an identity hand-over does, so "copy every report in workspace A to workspace B" is one run.
7. The run does not return the projected result of a step that hands content over, in its reply or through `read`, because that result would carry the content the review hides.

## Choices made where the reviews left one open

- **Where the pairing is recorded.** A document-level `content` key naming the whole body member, as the corpus review proposed, not `handed_over_by` on each member record as the MCP review proposed. A content input is a subtree whose members have different kinds, and list elements must be copied together.
- **Under `proposed`.** Content is listed under `proposed`, as the case page expects, so the client sees what the plan filled by itself. `ProposedBinding` carries `content` in place of `list` and `override`.
- **Replacing the proposal.** Any answer under the input drops the whole proposal. Mixing a person's member with copied members would be an edit in transit, which this change does not do.
- **Which reads pair.** Every pair the corpus derives is used, item definitions and settings alike, and only those. Typed-to-generic definition pairs are not derived, because nothing ties the generic `type` input to the source item.
- **Size.** The existing request limit of 1 MB stands. A larger definition stops with the existing refusal, which names the size and the limit.
- **Review threshold.** One configured length for every composed request. A text at or under it is shown as it is.
- **Undeclared members inside a list element.** Refused by the existing shape check, not removed.

## Alternatives considered

- **The client copies the content.** Rejected: it cannot exceed the reply and input caps, and it puts content in the conversation.
- **Pairing by member names and types in the MCP.** Rejected: the corpus review measured 92% false pairings from structure alone. The corpus derives pairs with a collection rule and the MCP follows them.
- **The runner reading the saved file.** Not needed: the runner already holds the body. Part A's read serves single calls.
- **Showing the payload up to the projection limit.** Rejected: the review states size and SHA-256 so that the person can compare without the content entering the conversation.

## Consequences

- A value-source rules file must carry the `content` group; a value-source file may carry `content`. The corpus that derives them is the companion change in the corpus repository.
- Reviews of every composed write change: a long text is now shown as size and SHA-256. The digest of an uncertain write is computed over that review.
- The saved response files, their one-hour handles and the 256-handle limit are unchanged; see `docs/limitations.md`.

## Not done

- **Checking that the service kept the content unchanged.** Seen on the development tenant on 2026-11-16: a notebook created from a definition was read back with another SHA-256, although the bytes sent equalled the bytes read from the source (the hash in the confirmation matched the source read). Fabric rewrites notebook content when it stores it. The size and SHA-256 identify what is sent; a copy is checked by reading it back and comparing what the person cares about.

- Editing a part on the way (a report's dataset binding, for example).
- A request body over 1 MB.
- Pairing a typed definition read with a generic create.
- A run on a tenant. `Items_GetItemDefinition` saving its response and returning a handle is confirmed from the code for both its 200 and its long-running 202 path, and by an offline test of the 200 path; it was not called on the tenant.
