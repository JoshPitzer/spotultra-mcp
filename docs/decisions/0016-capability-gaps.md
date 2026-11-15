# Capability gaps: saying plainly what Microsoft does not offer

Status: implemented at the owner's direction (item-sharing remedy 2), with the matcher revision below (uncounted words, later occurrences), and built into `dist/cli.mjs` sha256 `762d9386bbc0727733d9afcf7bfa9634069aceac8eee8b2c75069c4c5fae3ac7`. The offline suite passed on that build on 2026-11-15 (343 tests, 338 pass, 5 skipped, 0 fail), and the static checks pass. Not tested on the tenant: the corpus file it reads is specified but not yet published (remedies 1 and 3, for the corpus session). Amends [0005](0005-corpus-driven-api-operations.md) and [0008](0008-planned-operation-chains.md).

Date: 2026-11-15.

## Problem

A test needed a person to have direct access to one lakehouse. Microsoft documents no public API for item sharing or item permissions: the Fabric Items API has none, and sharing and direct access are portal steps. The MCP said nothing of the kind. Searching "share lakehouse with a user" or "item permission" returned only near-matches, an external data share (`fabric/360`, for recipients in another tenant) and a OneLake data access role (`fabric/355`, data inside an item). Neither gives item access, and nothing pointed to the nearest supported route, a workspace role.

## Decision

1. **The corpus declares gaps.** An optional root file `capability-gaps.json`, version `1.0`, lists capabilities Microsoft does not offer through its public API. Each entry gives Microsoft's position and sources, the phrases that ask for it, the nearest supported operations in order with what each gives, and near-matches with what they are. The MCP validates it like `in-kind-lists.json`: absent means no gaps; an unreadable, unknown-version or invalid file (an unknown, repeated or retired operation, or a gap with no phrase) makes the corpus unusable at setup and update, and `operation_search` reports `capability_gaps_unavailable`.
2. **Search answers the gap first.** When one of a gap's phrases occurs in the query, `operation_search` returns `capability_gaps` before its results: `available: false`, the statement and evidence, `nearest` and `not_this`, each with the operation's name. Results that are a near-match of that gap carry `not_for`; a near-match is not marked when the query does not ask for the gap, so a request that really wants it (for example the access listing `fabric/384`) is not told otherwise.
   - **How a phrase occurs.** Words are letters and digits, compared without case after a light stem: one ending of `-ing`, `-ed`, `-es` or `-s` is removed (not `-s` after `s`) when at least three letters remain, then a final `e` (settings `gap_stemming` in `config/sources/layout.json`). So "share" also matches "sharing", "shared" and "shares". The phrase's words must appear in its order, with at most `gap_word_window` (2) other words between neighbours: "sharing a lakehouse with a user" matches "share lakehouse"; "the lakehouse is shared" does not. Product names (`gap_uncounted_words`: power, bi, fabric, microsoft) between neighbours are not counted, so "share a Power BI report with a colleague" matches "share report with"; such a word still matches when the phrase itself holds it. When a phrase word occurs more than once, each occurrence within reach is tried (revision below).
   - **Measured.** Run against the name, summary and search terms of every live operation as a stand-in for queries, the order-and-window rule matched fewer texts than plain word sets did (for example "share item" 15 instead of 20, "grant item access" 0 instead of 7). "share report" matches 10 texts that speak of "shared reports"; the corpus should prefer "share report with" (1).
3. **Plans say it before a run.** When the plan's stated need matches a gap, the plan carries `capability_gaps`, and a goal step whose operation is a near-match of that gap carries `not_for`. Planning still proceeds, because a near-match may be exactly what the person wants (a real external share). The plan's digest covers the gaps file only when a gap is shown, so other plans keep their digest.
4. **Tool descriptions** for `operation_search` and `operation_plan` tell the agent to tell the user, with the routes in order.
5. **Installed with the corpus.** `capability-gaps.json` is added to the files setup installs (`corpusContent`), and `spotultra_status` shows its status beside `in_kind`.

## Order of release

The MCP must ship first: setup installs only root files the MCP lists. An older MCP never installs the file; this MCP treats it as absent until the corpus publishes it. The corpus change is specified for the corpus session in the developer notes (`corpus-change-capability-gaps-2026-11-15.md`).

## Not done

- A portal hand-over for portal-only capabilities (remedy 4) waits for the credential hand-over decision.
- Articles and determiners count toward the window. Leaving them uncounted was measured and rejected (revision below).
- Matching is by phrase words, not by meaning; the corpus chooses the phrases. A passive wording ("the lakehouses shared with Ann") reverses the order and needs its own phrase if wanted.

## Revision: product names are not counted, and later occurrences are tried

"share a Power BI report with a colleague" did not match "share report" or "share report with": three words (a, Power, BI) stand between "share" and "report", and the window is 2. A product name says nothing about what is asked, and a request made of a Power BI and Fabric tool often carries one.

Changes:

1. **Uncounted words.** Words listed in `gap_uncounted_words` (`config/sources/layout.json`), stemmed like every other word, do not count toward `gap_word_window`. The list holds product names only: power, bi, fabric, microsoft. The window stays 2 for every other word.
2. **Later occurrences.** The matcher took the first occurrence of the next phrase word and went on from there, so a phrase of three or more words could miss when that word occurred twice ("share reports, reports on sales with Ann" against "share report with"). Every occurrence within reach is now tried.

Measured on 2026-11-15 against the corpus session's final 15 phrases and every non-empty line of `search-terms.md` and `what-it-does.md` of the 1,208 live operations (54,921 lines), as a stand-in for queries: the product-name list matches the same lines as before for every phrase (no line added, none lost). A wider list that also left articles and determiners uncounted (a, an, the, my, our, your, this, that, these, those) added 5 lines, all of them not requests for the gap ("bring shared data into my lakehouse", "what external data shares exist on this Lakehouse", "end an external data sharing invitation on my Lakehouse", and two "read permissions on that particular Lakehouse"), and was not needed for the wordings that missed, so it was rejected. None of the 15 phrases holds an uncounted word.

Rejected: widening the window to 3. It loosens every phrase for every word and still misses "share the Sales Power BI report with Ann".
