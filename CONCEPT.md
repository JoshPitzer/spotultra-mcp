# Value-Source Planning 1.0

## Summary

Value-source planning is a method for letting an AI agent carry out multi-step API work without guessing. Given a corpus that records where every request input's value comes from:

1. **Plan backward.** Start from the operation that achieves the goal and follow each input to its source, until every input is held or asked for.
2. **Show the plan.** Return the steps, the questions for the person and anything that blocks the plan, before a single request is sent.
3. **Run exactly what was shown.** Execute only a plan whose digest matches, and confirm every write with the person first.

## Introduction

Most API operations cannot be called with what a person actually says. "Show the refresh history of the Sales model in the Finance workspace" names two things, but the operation takes two opaque IDs. Each ID must first be found by calling another operation, which may need IDs of its own.

An agent can bridge this gap in three ways today:

- **Guess.** The agent infers which call returns the value from field names or from its own reasoning at run time. The result differs between runs and can't be reviewed before anything happens.
- **Follow an authored workflow.** Someone writes the chain by hand. This covers only the chains someone thought to write, and each one must be maintained as the API changes.
- **Ask for the ID.** People do not know IDs.

All three get worse when the chain ends in a write, because a wrong guess then changes or deletes real data.

Value-source planning replaces the guess with a record. Where each input's value comes from is settled once, in advance, in a corpus that is reviewed and checked by machine. Planning is then a deterministic walk over that record, not a decision made at run time.

## Terminology

| Term | Meaning |
| --- | --- |
| **Operation** | One callable API request, with a contract for its inputs and its response. |
| **Input** | One member of an operation's request: a path parameter, query parameter, header or body member. |
| **Kind** | The category that says where an input's value comes from. Every input has exactly one. |
| **Value source** | For an input of kind `identity`, the one list operation that supplies its value, and how to read and match that list's records. |
| **Corpus** | The published set of operations, contracts and value sources. |
| **Goal** | The operation, or ordered operations, that achieve the outcome the person asked for. |
| **Plan** | The steps, input bindings, questions and blocked inputs computed for a goal. |
| **Digest** | A cryptographic hash of a plan's content. |
| **Planner** | The component that computes a plan from a goal, answers and the corpus. |
| **Runner** | The component that executes a plan. |
| **Person** | The human on whose behalf the agent acts. |

## Specification

The key words "MUST", "MUST NOT", "SHOULD" and "MAY" in this document are to be interpreted as described in [RFC 2119](https://www.ietf.org/rfc/rfc2119.txt).

### The corpus

1. The corpus MUST give every input of every operation exactly one kind:

   | Kind | The value comes from |
   | --- | --- |
   | `identity` | a record returned by one specific list operation |
   | `fixed_values` | the values the operation's contract allows |
   | `person` | the person: a name, a date, content they write, or a value only they hold |
   | `same_record` | a member of a record already selected for another input of the same call |
   | `option` | a choice that shapes the request, such as a filter or a format |
   | `runtime` | a value the runtime handles itself, such as paging or an operation handle |
   | `gap` | nothing the corpus can supply; the gap is named |

2. Every `identity` input MUST have exactly one list as its value source. The source MUST state:
   - the list operation;
   - where the records and their identities are in the response, and where their names are if they have names;
   - which members a person's words may match;
   - the list's scope and paging;
   - how the list's own inputs are bound.

   An entry MAY also name earlier operations that return the same identity, such as the operation that creates the record.
3. Value sources MUST be derived from the operations' contracts and API specifications by an ordered set of rules and a table of rulings. Every input's entry MUST record the rule or ruling it rests on, and every ruling MUST record its reason.
4. A source MUST NOT be inferred from a response member's name alone. A source MAY be derived from an input's own name only by a stated rule that ties the name to the collection whose path owns that identifier.
5. The corpus MUST be checked by machine against each operation's contract. A stale, ambiguous or malformed value source MUST fail the check.
6. An `identity` input that no list can supply MUST be recorded as a named `gap`, settled by a ruling. It MUST NOT be left out or guessed.

### Planning

7. The planner MUST start from the goal and resolve each `identity` input through its value source. It asks the person which record is meant, plans a read of the source list for the answer, and resolves that list's own inputs the same way, until it reaches lists that need nothing further. Where a step already in the plan returns or holds the value, the planner MAY use that value in place of a list read.
8. The planner MUST be deterministic: the same corpus, configuration, goal and answers MUST produce the same plan and the same digest. The digest MUST cover the goal, the answers and the content of every contract and value source the plan uses.
9. The planner MUST NOT call the API, and MUST NOT use a language model to choose a source or a step.
10. The planner MUST refuse a goal operation whose value source is unavailable, and MUST say why. Where the value source of a supplying list is unavailable, the planner MUST block the input that list would fill.

### The plan

11. A plan MUST contain:
    - its steps in order;
    - every input with its state, and its binding where it has one;
    - the questions the person must answer;
    - the blocked inputs;
    - its digest.
12. Each question MUST say why it is needed and which answer forms it accepts.
13. A plan is runnable only when no question is open and no input is blocked.
14. A plan MUST be returned before anything is executed. Computing a plan MUST NOT change any data.

### Execution

15. To start a run, the runner MUST compute the plan again from the goal and answers, and MUST refuse to start unless the digest matches the one it was given. When an answer changes during a run, the runner MUST plan again with the new answers.
16. Before the runner selects a record or reports that none exists, it MUST read the source list to its end, with these limits:
    - Where a list cannot be read to its end, the runner MUST NOT select from it without asking the person.
    - A list too large to read in full, such as a directory, MAY be read through a filter that a ruling names.
    - An identity the person gives directly that its list does not return MAY be accepted only when another read proves the record exists.
17. The runner MUST compare the names a person states with record members as whole values, after trimming, Unicode normalization and case folding. It MUST NOT select a record by substring or approximate similarity.
    - Approximate similarity MAY be used to suggest candidates in a question.
    - A person's word for one of a contract's allowed values MAY be mapped to that value by fixed, documented steps.
    - A condition the person states over a set of records MAY test the start, the end or a part of a value.
18. The runner MUST select a single record only when exactly one matches. Among several matches on an identity, one that equals the given identity exactly counts as the only match. With no match, or with several, it MUST stop and ask the person, showing the candidates; it MUST NOT pick one. Three cases are not governed by this rule:
    - a goal over a set takes every record that meets the stated conditions;
    - a plan that only reads, and finds no matching record, ends with an empty result;
    - where the person asks explicitly for the latest record under a parent, the runner takes that record.
19. Before the runner sends an operation that the corpus marks as a write, it MUST stop for confirmation. The confirmation MUST show the records the write will change and MUST be bound to them, so that approval of one set of records cannot be used for another. The agent MUST put the confirmation to the person and MUST NOT answer it itself.
20. Where a later write takes a value that an earlier write returns, the runner MUST check that the later request can be composed before it sends the first write, using stand-in values for the results that do not exist yet. Where no stand-in exists for a value, this check MAY be skipped for that request.
21. The runner MUST record a write durably before sending it. After a restart it MUST NOT resend a write whose outcome is uncertain.
22. Where a goal repeats over a set of records, the runner SHOULD do the repetition itself and return the result, without passing each intermediate list through the agent.

## Example

The goal is the operation that returns a model's refresh history in a workspace. The identifiers below are from the reference corpus.

```
goal  power-bi/183  GET /groups/{groupId}/datasets/{datasetId}/refreshes
        groupId    identity  ←  power-bi/132  list workspaces
        datasetId  identity  ←  power-bi/160  list datasets in a workspace
                                  groupId  ←  bound from the goal's groupId
      power-bi/132 needs no identity, so the walk ends there.
```

The plan that results:

| Step | Operation | What happens |
| --- | --- | --- |
| 1 | `power-bi/132` | Read the workspaces and match the one named "Finance". |
| 2 | `power-bi/160` | Read that workspace's datasets and match the one named "Sales". |
| 3 | `power-bi/183` | Read the refresh history. |

The plan asks two questions, which workspace and which model, and the person answers both in words. If "Finance" matches two workspaces, the run stops and shows both (rule 18).

The same two value sources serve a different goal, *refresh the model* (`power-bi/184`), with no extra authoring. Because that goal is a write, the run stops for confirmation before the refresh is sent (rule 19).

## Why use value-source planning

- **Repeatable.** The same request produces the same plan every time, so a plan can be tested and trusted.
- **Reviewable.** Every binding traces to a recorded rule or ruling. The person sees the plan before it runs, and the digest proves that what ran is what they saw.
- **General.** Chains are computed, not written. Every combination the corpus supports can be planned without anyone authoring a workflow for it.
- **Explicit about its limits.** An input with no source is a named question, gap or blocked input. Nothing is filled silently.
- **Safe for writes.** Nothing is changed without confirmation, and nothing uncertain is sent twice.
- **Light for the agent.** The agent carries a goal, a few answers and a result. It doesn't carry the API surface or the intermediate lists.

## FAQ

### Does the method need a language model?

No. The planner and runner use none. A language model is useful on either side of them: turning the person's request into a goal, and putting the plan's questions to the person in plain words.

### How is this different from inferring dependencies, as API fuzzers do?

Fuzzers such as [RESTler](https://github.com/microsoft/restler-fuzzer) infer producer-consumer dependencies between requests from the API specification, and build request sequences from them to find bugs. Here each input has one source, fixed by a recorded rule or ruling and checked against the contract (rules 2 to 5), and planning runs backward from a goal the person wants.

### How is this different from workflow descriptions such as Arazzo or OpenAPI Links?

[Arazzo](https://spec.openapis.org/arazzo/latest.html) describes workflows that someone authors, step by step, passing values between steps with runtime expressions. OpenAPI Links are likewise written by the API's author, one link at a time. Here nobody writes a chain. The corpus records one source per input, and every chain follows from those records.

### How is this different from letting a model chain tool calls?

In [RestGPT](https://arxiv.org/abs/2306.06624), a model plans sub-tasks, selects the APIs and fills their parameters as the work proceeds. [Reverse Chain](https://arxiv.org/abs/2310.04474) is the closest in direction: it also starts from the final API and works backward, but a model selects each API and completes each argument. Here the model chooses nothing in the plan (rule 9), so the plan is the same on every run and can be approved before it executes.

### What happens when a value has no source?

An identifier that no list can supply is recorded as a `gap`, and the plan says so. The person can supply the exact value, or the plan stays blocked. It is never guessed (rule 6). Any other input that no rule settles is of kind `person`, so the plan asks for it.

### Does it only work for Microsoft APIs?

No. The reference corpus covers Microsoft Fabric, Power BI and OneLake, but the method applies to any API family where resources are identified by values people don't know and list operations return those values beside names people do know.

### Who decides a source when the rules cannot?

A ruling, recorded in the corpus with its reason. The ruling is part of the published record, so anyone can inspect or challenge it.

## Reference implementation

- **[spotultra-corpus](https://github.com/JoshPitzer/spotultra-corpus):** value sources for more than 1,200 Microsoft Fabric, Power BI and OneLake REST operations, with the derivation rules, rulings and checks.
- **[spotultra-mcp](https://github.com/JoshPitzer/spotultra-mcp):** the planner (`operation_plan`) and the runner (`operation_run`), served to AI agents over the Model Context Protocol.

### Conformance notes

The reference implementation was checked against this specification on 6 December 2026. The corpus check passed for all 1,211 live operations and 6,162 inputs. The implementation departs from the rules, or goes beyond them, in these places:

- **Rule 8:** the digest covers the goal, the answers, the contracts, the value sources and the corpus rules. It does not cover the enumeration files, the record of retired operations, or the server's own settings, so a change to one of those can change a plan without changing its digest.
- **Rule 16:** 13 identity inputs take their value from a list that returns only its first page. The runner asks the person before using a match from such a list.
- **Rule 19:** an operation sent with POST that only reads, such as a search, is not a write and runs without confirmation. The runner cannot tell whether a person or the agent answered a confirmation; rule 19 places that duty on the agent.
- **Rule 20:** in a run over many records, the check is made for the first record only.
- **Rule 21:** the durable record is kept only when the server is configured with a folder for its runs. Without one, the record is held in memory.

## About

Value-source planning was conceived and first implemented by Joshua Pitzer, and first published in November 2026 in the two repositories above.

To cite it:

> Pitzer, J. (2026). *Value-Source Planning 1.0.* https://github.com/JoshPitzer/spotultra-mcp/blob/main/CONCEPT.md

## License

This document is licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Redistributions must keep the attribution in the `NOTICE` file (Section 4(d)). Work that builds on the method is asked to credit it as "value-source planning (Pitzer, 2026)".
