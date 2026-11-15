# In-kind lists: reading one resource from two planes

Status: implemented at the owner's direction, with offline tests and a live read against the development tenant; the corpus file is not yet published. Amends [0008](0008-planned-operation-chains.md) decision 1: the value-source layer remains the only source of chains, and a second corpus document may now add an in-kind list to a list that a chain reads.

Date: 2026-11-15.

## Problem

Fabric, Power BI and OneLake expose operations on the same resources. An audit of the corpus found 296 operations in 29 cross-plane groups. Their lists do not return the same records, and Microsoft documents no general rule for which is complete.

The case that prompted this: `fabric/15` (list connections) omitted three Analysis Services connections that `power-bi/123` (list a gateway's data sources) returned with the same record IDs, while Fabric returned connections on a gateway for which Power BI answered 401. A plan built on `fabric/18` to delete every Analysis Services connection therefore selected nothing and reported that nothing was to be done. A plan built on Power BI could not be written at all, because "every gateway" and "every matching data source" are two sets.

Choosing one plane per resource was rejected: it needs a truth about each plane that only holds for one tenant on one day.

## Decision

1. **The join is declared in the corpus**, in an optional root file `in-kind-lists.json`. A root file is used, not a key in each value-source file, because the relation belongs to two operations and must have one owner, and because a new per-operation key would force a value-source schema change on every operation.
2. **The join happens where a list is read.** After the run reads the list a plan asked for (the primary), it reads each declared in-kind list, writes those records in the primary's shape through a declared member mapping, and merges by a declared key. A record on both sides keeps the primary's values. A record only on the other plane is appended. Name lookups, ID lookups, set selection, conditions and bindings work on the result unchanged. The set model is not touched.
3. **The other list's inputs are filled from data.** `from_records` reads the other list once per distinct value of a member of the primary's records. `and_own_source` adds the identities of the other list's own source. `from_input` copies one of the primary's inputs. `where` keeps only the other list's records whose member equals one of the primary's inputs.
4. **A failed in-kind read is reported, not fatal.** A `failed` or `refused` read, or one whose request cannot be composed, is recorded with its input value, HTTP status and error code, noted on the run, and skipped. It is remembered for the run and not resent. A refusal before anything is sent ends that list's remaining reads. A pause, a throttle stop and a cancellation propagate as before. A failure of the primary still stops the run.
5. **Writes are withheld for records found only on the other plane**, unless the join names the write operation under `writes` with evidence. Such a record is selected, named and reported with the list it was found through, and nothing is sent for it; read goals for it still run. A record token is accepted only for an input that reads the list the token was issued for, so a token from the other plane's list cannot stand in as a write target. No `writes` entry is declared for connections.
6. **Nothing unsupplied is assumed.** A binding that needs a member the mapping does not supply, on a record found only on the other plane, stops the run. A condition on such a member leaves the record out and reports it as undecided.
7. **Every result says what was combined.** The report (reads, matched, added, differing, skipped, incomplete, failures) appears on the step, in the list result, in the empty-set stop, in the zero-match question and in the confirmation. Confirmation targets carry `found_through`. The confirmation digest covers the withheld records and the failed reads. The original record of an in-kind-only record stays readable through `read` and is never bound.
8. **The plan shows and digests it.** A step that reads a joined list carries `in_kind`. The in-kind operations go through the planner's normal load, so `plan_sha256` covers their contracts and value sources, and it also covers the join file's digest when a plan uses a join. A plan that uses no join has the same digest as before.
9. **An invalid join file is refused, not ignored.** The shape is closed and versioned (`config/sources/shape.json`, `kin_versions`). Beyond the shape, the loader checks that operations are live, that the collections are lists of those operations, that members belong to their collections, that every required input of the other list is filled, that an own source needs no inputs, that at most one input is filled from records, that a pair is joined once, and that `writes` name write operations. An invalid file makes the corpus invalid for install and update, and plans are refused with `in_kind_lists_unavailable`. An absent file means no joins. One case is narrower: when a joined operation is live but its value-source file is unusable, only that read is unavailable; the plan step and the run report say so and the list is read alone.

## The file

```json
{
  "schema_version": "1.0",
  "document": "in-kind-lists",
  "groups": [
    {
      "id": "connections",
      "resource": "Connections (Fabric) and gateway data sources (Power BI)",
      "evidence": "what was observed, where and when",
      "reads": [
        {
          "list": { "operation": "fabric/15", "records": "response:value[]", "key": "response:value[].id" },
          "with": { "operation": "power-bi/123", "records": "response:value[]", "key": "response:value[].id" },
          "inputs": [ { "input": "path_parameters:gatewayId", "from_records": "response:value[].gatewayId", "and_own_source": true } ],
          "members": [
            { "to": "response:value[].id", "from": "response:value[].id" },
            { "to": "response:value[].connectionDetails.type", "from": "response:value[].datasourceType",
              "values": [ { "from": "SharePointList", "to": "SharePoint", "evidence": "..." } ] }
          ],
          "writes": [ { "operation": "fabric/18", "evidence": "..." } ]
        }
      ]
    }
  ]
}
```

Each direction is its own entry. `members` must include the key. A member with no `values` carries its value across as it is. A member with `values` carries only the listed pairs, each with its evidence; a value that is not listed is not supplied for that record, so one plane's vocabulary is never passed off as the other's.

## Alternatives

- **A rule per resource for which plane to use:** rejected; see Problem.
- **A union set, or several sets per plan:** not needed for reads once the join is at the list, and both change the item model and the confirmation.
- **Client-side combination with pointers in search:** leaves the merge to the client model, which 0008 set out to remove.
- **A key in each value-source file:** rejected; see decision 1.
- **Parallel reads:** rejected for now. The Power BI reads depend on values from Fabric's records, and mixed parallel traffic has a recorded sign-in risk ([review remediation](../development/review-remediation.md)).

## Consequences

- New `src/sources/kin.ts`; changes in `planning/`, `runs/` and `composition/`; new limits and texts under `config/runs/` and `config/sources/`. See [API operations](../development/api-operations.md#in-kind-lists).
- The corpus must publish `in-kind-lists.json` before any installation behaves differently. Older builds never check the file out.
- Deferred, and listed in [limitations](../limitations.md): pointers in search, describe and the instruction pages; the join file in the `corpus check` and `corpus update` previews and in `spotultra_status`; a per-record choice of write operation; joining parent lists (gateways), which this case showed are incomplete on both planes; conditions on a list read as a goal.
