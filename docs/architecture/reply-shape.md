# Reply shape standard

Every reply a SpotUltra tool returns to an agent follows this standard. Use it to audit existing replies, design new ones, and refine reply shapes.

A reply contains only what the agent needs to do one of three things:

- answer a question,
- proceed to the next step, or
- remediate an error.

Anything else is waste. It costs the agent tokens on every call and hides the part it needs.

## Reference reply

The `operation_search` dimensions reply is the reference shape. `packages/server-core/src/catalog/search.ts` assembles it, `packages/servers/api-operations/src/server/operations.ts` adds the operation chains, and `packages/servers/api-operations/src/server/compact.ts` compacts it. The gateway returns it as `result` inside `{"kind", "server_id", "tool", "result"}`. For a request to list workspaces, the result is shown below. It is abridged to five of its 17 rows, and each lookup table keeps only the entries those rows use:

```json
{
  "dimensions": {"action": "list", "resource": "workspace", "part": "whole", "parent": null, "scope": "tenant", "selection": null, "access": "user"},
  "filters": {},
  "total": 17,
  "offset": 0,
  "items": {
    "columns": ["id", "operation", "method", "path", "sources"],
    "rows": [
      ["fabric/106", "Workspaces_ListWorkspaces", "GET", "/v1/workspaces", null],
      ["onelake/83", "Service_ListContainers", "GET", "/", null],
      ["fabric/57", "Domains_ListDomainWorkspaces", "GET", "/v1/admin/domains/{domainId}/workspaces", 1],
      ["fabric/105", "Workspaces_ListWorkspaces", "GET", "/v1/admin/workspaces", null],
      ["fabric/644", "Workspaces_ListWorkspaceAccessDetails", "GET", "/v1/admin/workspaces/{workspaceId}/users", 2]
    ]
  },
  "next_offset": null,
  "source_lists": {"1": [["fabric/62", "path_parameters:domainId"]], "2": [["fabric/105", "path_parameters:workspaceId"]]},
  "selectors": {"onelake/83": {"conditions": [{"location": "query", "name": "comp", "operator": "equals", "value": "list"}, {"location": "query", "name": "resource", "operator": "absent"}]}},
  "linked_operations": {"fabric/62": ["Domains_ListDomains", "GET", "/v1/admin/domains"], "fabric/105": "Workspaces_ListWorkspaces"}
}
```

- `sources` is an integer key into `source_lists`. Identical lists share one key. Each list entry is `[id, input]`, or `[id, input, for]` when the input feeds an intermediate operation.
- `linked_operations` describes each operation referenced from `sources`, `produced_for` or `replaced_by`. The form is `[operation, method, path]` when the operation is not a row, and the bare operation name when it is a row.
- `next_offset` is the offset to send for the next page, or `null` on the last page.

Other keys appear only when they apply:

| Key | Appears when |
| --- | --- |
| `limit` | The agent sent a limit. |
| `values_not_used` | A dimension value had no words to match, so that dimension was left out of the search. |
| `values_in_no_operation` | A dimension value matched no eligible operation. |
| `deprecated_matches` | Deprecated operations also matched. They are listed apart from `items`. |
| `selectors` | A row is told apart from another on the same path by query conditions. Keyed by row id. |
| `produced_for` | A row's result feeds the inputs of other operations. Keyed by row id. |
| `by_name` | A row has inputs `operation_plan` can look up from a name. Keyed by row id. |
| `retired` | A row is retired. Keyed by row id, with `replaced_by` when there is a replacement. |
| `next` | A write row has `sources` or `by_name`. |
| `chains_unavailable` | The source chains could not be loaded. Holds the reason. |
| `capability_gaps_unavailable` | The capability gaps file could not be read or failed validation. Holds the reason. |

## Where the reference falls short

The rules below take precedence over the reference. The reference still breaks them in these places, which are open work and not part of the standard:

- `filters` is always sent, `{}` when the agent sent none, and `offset` echoes the default `0` (rules 3 and 5).
- `next_offset` is sent as `null` on the last page instead of being left out (rule 6).
- `columns` is fixed, so `sources` appears even when no row has sources. In the full reply only 5 of 17 rows have it, so it belongs in a keyed table (rule 3).
- `values_not_used` entries and `deprecated_matches` carry `says` text. `next` carries the plan-first instruction as prose (rule 4).
- `linked_operations` repeats the name of an operation that is also a row (rule 1).
- The gateway envelope repeats `operation_search` in both `kind` and `tool`, and restates `server_id` (rules 1 and 5).
- Its key names are literals in `compact.ts` and `search.ts`, except `retired` (see the last line).

## Rules

### 1. Normalized: each fact once

- A value, list, form or record is stated once in the reply. Every other place refers to it by key.
- Data shared by several entries goes in a keyed table at the top level, with keys that are small integers or existing ids. In the reference, `sources: 1` points to `source_lists["1"]`, and an identical source list is stored once however many rows use it. An operation that is only referenced is described once, in `linked_operations`.
- A repeated structure is never copied per item, per branch or per round. That covers forms, value lists, type lists, notes and texts.

### 2. Tabular for uniform entries

- Entries with the same fields are one table: `{"columns": [...], "rows": [[...], ...]}`.
- Field names appear once, in `columns`.
- An absent cell is `null`. Row length never varies.
- Entries whose fields differ by kind are split into one table per kind. They are never padded into one wide table.

### 3. Optional data only where it exists

- A field or table appears only when at least one entry has it. An empty table, list or object is left out.
- The primary result is the exception. It is always present, even when empty, because it is the answer: `items: []` means nothing matched.
- A per-entry extra goes in a table keyed by the entry's id, such as `selectors`, when fewer than half the rows have it. Otherwise it is a column with `null` cells.

### 4. No prose beyond what drives the next action

- The reply has no `says`, notes, rationale or explanation that restates the tool's instructions. Instructions are read once, through `spotultra_search`; replies do not repeat them.
- A question carries one short `ask` only when the agent must read it to answer.
- An explanation appears only at the point of failure: in the refusal or stop that the agent must remediate, naming what was wrong and what to send instead.
- A rule the server enforces is not described in advance. It shows up as its effect: an allowed-values list, or a refusal when it is broken.

### 5. No echo or derived data

- The reply does not repeat what the agent sent: answered inputs, the goal, the full request.
- It omits values the agent already holds or can work out.
- It omits internal or audit data, such as hashes, timings, read counts and internal refs, unless the agent must send it back. A value the agent must send back (a token, `next_offset`, a run id) is the minimum needed to continue.
- A small echo is kept only when it tells the agent how its request was read, as `dimensions` does in the reference by naming the dimension each positional value filled.

### 6. One shape across reply kinds

Plans, runs, confirmations and refusals use one top-level key for each concept, with the same name and structure in every reply kind and every tool. The table is the target. Plan and run replies do not follow it yet; see "Where plans and runs fall short".

| Concept | Key | Shape |
| --- | --- | --- |
| Whether the plan can run | `runnable` | Boolean. |
| What the agent must answer | `questions` | Table of `ref`, `kind`, `ask`, `form`. |
| How an answer is given | `forms` | Keyed by a short form key. Questions, branches and optional inputs refer to it. |
| Allowed values | `values` | Keyed by a short list key. Forms refer to it. |
| Lists that answers are looked up in | `lists` | Keyed by list ref. Each entry holds that list's conditions. |
| Alternatives the agent chooses between | `branches` | Table of `branch`, `members`, `optional`, `forms`. |
| Inputs the agent may answer | `optional` | Table of `ref`, `form`. |
| The run and its state | `run_id`, `status` | Strings. |
| What the agent confirms | `confirmation` | `digest`, with tables `targets`, `defaulted` and `writes` (`operation`, `method`, `url`, `body`). |
| The error to remediate | `error` | `{"code", "message"}`, plus only the fields that name what was wrong. |
| The next page | `next_offset` | Present only when there is a next page. Absent on the last page, per rule 3. |

Before adding or changing a reply kind, check its keys against this table and reuse them. Record any kind that differs as a deviation.

### Where plans and runs fall short

- `questions` is a list of objects with `ref`, `kind`, `ask` and `answer_forms` (or `answer_forms_as`), and sometimes `why`. There is no top-level `forms` or `branches`: branches sit in `answer_forms.branch`.
- Shared allowed values are `value_sets`, not `values`. `condition_forms` is a separate key.
- `optional` is grouped by goal as `[{"goals", "inputs"}]`.
- `confirmation.writes` is grouped by step (`step`, `operation`, `name`, `requests`, `shown`), not a table of requests.
- Errors come as `error: {code, message, details}`, with `message` always present. Stopped runs report a second key, `stop: {reason, detail}`, in place of `error`.
- `named_records`, `defaulted`, `written_lists`, `without_content`, `if_unlisted`, `condition_forms` and the set and confirmation views carry `says` or other prose (rule 4).

## Applying the standard

- **Auditing:** classify every field as answer, proceed, remediate, or waste. Remove waste, and move duplicates into a keyed table. Report each reply's size before and after.
- **Designing:** start from the reference shape and the keys in rule 6. Add a field only after naming which of the three needs it serves and why no existing field serves it.
- **Refining:** a change that grows a reply must say which rule the added bytes serve. Growth from repeated or explanatory text is a regression.
- **Measuring:** measure the reply as the agent receives it, gateway envelope included, in characters. Use a fixed request recorded with the change. For `operation_search` that is the list-workspaces request above. Record the size with the change.

Texts, key names and codes in replies come from each package's config. The reference does not yet do this for its key names (see "Where the reference falls short").
