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

## What is new

Value-source planning builds on ideas that existed before it: planning backward from a goal, with or without a language model; describing what an API input refers to, or which operation lists its values; showing a plan before running it, and binding a run to an approved plan; and asking the person when a reference is ambiguous. [Relation to earlier work](#relation-to-earlier-work) names that work. What this specification adds is the combination of five things:

1. **A recorded source for every input.** Every input of every operation has exactly one kind, and every `identity` input has exactly one list that supplies it, with how to read and match that list's records. Each entry rests on a recorded rule or ruling and is checked by machine against the operation's contract. An identity that no list can supply is a named gap (rules 1 to 6).
2. **Planning without a model.** Because the sources are recorded, a plan is computed by following them backward from the goal. No language model chooses a step or a source, and the same request gives the same plan and the same digest (rules 7 to 9).
3. **A plan the person sees, and a run bound to it.** The plan is returned with its questions and blocked inputs before any request is sent. A run starts only when the plan, computed again, has the digest the runner was given (rules 14 and 15).
4. **Names matched to records by stated rules.** The source list is read to its end, within stated limits, before a record is selected. A person's words select a single record only when exactly one record matches them as a whole value. With no match or several, the run stops and asks (rules 16 to 18).
5. **Writes bound to what was confirmed.** A write is confirmed against the records it will change, or against the confirmed step that returns them, is recorded before it is sent, and is not sent again when its outcome is uncertain (rules 19 to 21).

The first item makes the others possible. The question "which call supplies this value?" is otherwise left to a model at run time, to a planner that matches names or service descriptions, to the person who writes a workflow, or, for the inputs a connector's author chooses, to a hand-written option list. Here it is answered once for each input, in a published record that anyone can inspect.

A web search in December 2026 of research papers, specifications, product documentation and open-source projects found the earlier work described below, and none that combines these five. The search was not exhaustive.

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
    - A later write that takes values an earlier write of the same confirmation returns, or values read back from what that write made, MAY be confirmed with it, before those values exist. The confirmation MUST then name, for each such value, the step and the field that return it, and for a read what it reads. Before the runner sends that write, it MUST check that the request differs from the confirmed one only in those values.
    - A write whose target or values must be chosen from records read after an earlier write, by a name, a condition or a place in a list, MUST be confirmed on its own, once they have been read.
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

## Relation to earlier work

### Automated service composition

Research on automated web service composition treats the chaining of services as a planning problem. Sheshagiri, desJardins and Finin's [planner for services described in DAML-S](https://userpages.cs.umbc.edu/finin/papers/aamas03b.pdf) (2003) uses backward chaining: given a goal and a set of services, it finds the services that satisfy the goal and turns their inputs and preconditions into new goals. It divides inputs and preconditions into external ones, which the user or an outside source such as a database provides, and internal ones, which only another service can provide. Composition succeeds when every outstanding goal is external. A [2011 survey](https://arxiv.org/abs/1107.1932) covers planning in this field. Value-source planning shares the backward direction and a similar division of inputs. It differs in where the link from an input to the operation that supplies it comes from. That planner finds the link while it plans, by matching each goal against the outputs and effects in the service descriptions, and its first version assumes that a single service satisfies each goal. Here the one list that supplies each identity is recorded in the corpus before any planning, with the rule or ruling it rests on, and is checked against the operation's contract (rules 2 to 5).

[The Pragmatic Proof](https://arxiv.org/abs/1512.07780) (Verborgh et al., 2015) composes hypermedia APIs with a generic Semantic Web reasoner, which generates a proof from semantic descriptions of what each API does. It checks a composition with a proof made before execution and another made after it. Here the plan is computed from recorded value sources, not from descriptions of what each operation achieves, and it is shown to the person before it runs (rule 14).

### Resource annotations

Google's API design guidance has an API declare a type for each resource ([AIP-123](https://google.aip.dev/123)) and annotate each field that refers to another resource with the type it refers to ([AIP-122](https://google.aip.dev/122)). It also requires a standard List method for every resource that is not a singleton ([AIP-132](https://google.aip.dev/132)), so the list for a referenced type can be found by convention. AWS [Smithy](https://smithy.io/2.0/spec/service-types.html) models bind an operation's input members to the identifiers of a resource, use the [`references` trait](https://smithy.io/2.0/spec/resource-traits.html) on a structure or string shape to define a reference to another resource, and let each resource name a `list` operation, the canonical operation that lists its collection. Both record what an input refers to, and from that a list can be found. Neither records which members of a listed record a person's words may match, a ruling with its reason where the convention does not settle the source, or a named gap where no list exists, and neither is a planner. A value source records these for every `identity` input (rules 2, 3 and 6).

### Option lists in connector definitions

Microsoft's connector definitions let an author attach [`x-ms-dynamic-values` or `x-ms-dynamic-list`](https://learn.microsoft.com/connectors/custom-connectors/openapi-extensions#x-ms-dynamic-values) to a parameter. The extension names the operation that returns the parameter's values, where they are in its response, which member is the value and which is its title, and how that operation's own parameters are bound. [Zapier dynamic dropdowns](https://docs.zapier.com/integrations/build-cli/dynamic-dropdowns) name, for an input field, the trigger or resource that lists its choices, the member that supplies the value and the member shown to the person. Both fill a list from which a person picks in a form, and both are written by hand for the inputs an author chooses. A value source has the same parts, and adds the list's scope and paging and the members a person's words may match (rule 2). In addition, every input has a kind, every entry rests on a recorded rule or ruling and is checked against the contract, and the planner follows the sources backward from a goal (rules 1 to 9).

### Dependency inference in API fuzzers

Fuzzers such as [RESTler](https://github.com/microsoft/restler-fuzzer) infer producer-consumer dependencies between requests from the API specification, and build request sequences from them to find bugs. Here each input has one source, fixed by a recorded rule or ruling and checked against the contract (rules 2 to 5), and planning runs backward from a goal the person wants.

### Workflow descriptions

[Arazzo](https://spec.openapis.org/arazzo/latest.html) describes workflows that someone authors, step by step, passing values between steps with runtime expressions. OpenAPI Links are likewise written by the API's author, one link at a time. Here nobody writes a chain. The corpus records one source per input, and every chain follows from those records.

### Models and planners for tool calls

In [RestGPT](https://arxiv.org/abs/2306.06624), a model plans sub-tasks, selects the APIs and fills their parameters as the work proceeds. [Reverse Chain](https://arxiv.org/abs/2310.04474) also starts from the final API and works backward, but a model selects each API and completes each argument. In [KAIJU](https://arxiv.org/abs/2604.02375), a model plans up front, and a separate kernel schedules the tools and authorizes each one. Here the model chooses nothing in the plan (rule 9), so the plan is the same on every run and can be approved before it executes.

[CGAP](https://arxiv.org/abs/2610.41040) (Shrestha et al., 2026) also keeps the model out of the choice of steps. It compiles a tool catalog deterministically into a PDDL model, with required inputs as preconditions and outputs as effects, and solves it with a classical planner; it also evaluates a dependency-graph planner that traces preconditions backward from the requested actions. A tool supplies an input when the names match exactly after normalization, and the paper defines the achievers of a fact as the set of actions that add it. A model turns the request into goals and, during execution, proposes the entity-specific calls the abstract plan leaves out; deterministic checks reject any that break the plan. Whether an argument refers to the intended entity is checked after the call, and the paper leaves confirmation before consequential calls to the application. Here each identity input has one list, recorded with its rule or ruling (rules 2 and 3), the record is selected by stated matching rules before it is used (rules 16 to 18), and every write stops for confirmation (rule 19).

[JitAPI](https://github.com/nk3750/jitapi) (2026), an MCP server, builds a dependency graph from an OpenAPI specification, finds the endpoints relevant to a request by semantic search, and adds the endpoints they depend on. The model then plans and executes the calls. Here the planner orders the steps and binds each input from the corpus (rules 7 to 9).

### Selecting the intended record

[Entity Binding Failures in Tool-Augmented Agents](https://arxiv.org/abs/2606.30531) (Babu and Indukuri, 2026) calls an agent's action on the wrong external entity, with the right tool, an entity binding failure. It evaluates entity-resolution preconditions, confidence-gated binding, clarification under ambiguity and provenance tracking. Rules 16 to 18 fix how a binding is made: the source list is read to its end, a single record is selected only on an exact whole-value match, and otherwise the run stops and asks.

### Saved and approved plans

Terraform can [save an execution plan](https://developer.hashicorp.com/terraform/cli/commands/plan) to a file, and [`terraform apply`](https://developer.hashicorp.com/terraform/cli/commands/apply) then performs the operations in that saved plan. Rules 14 and 15 apply the same principle to an agent's API work: the person sees the plan first, and the runner refuses any plan whose digest does not match.

[planlock](https://github.com/JosephCurwin/planlock) (2026), a proxy between an agent and its MCP tools, applies a similar principle to tool calls. The agent writes a plan, a person approves it through a separate channel, the approved plan is hashed, and the proxy blocks any call outside the plan's steps and argument limits. Here the plan is computed by the planner from the corpus, not written by the agent, and the runner computes it again and compares digests before it starts (rules 9 and 15).

## FAQ

### Does the method need a language model?

No. The planner and runner use none. A language model is useful on either side of them: turning the person's request into a goal, and putting the plan's questions to the person in plain words.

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
- **Rule 21:** the durable record is kept only when the server is configured with a folder for its runs. Without one, the record is held in memory.

## About

Value-source planning, as specified here, was conceived and first implemented by Joshua Pitzer, and first published in November 2026 in the two repositories above. It builds on the work named under [Relation to earlier work](#relation-to-earlier-work); what it adds is stated under [What is new](#what-is-new).

To cite it:

> Pitzer, J. (2026). *Value-Source Planning 1.0.* https://github.com/JoshPitzer/spotultra-mcp/blob/main/CONCEPT.md

## License

This document is licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Redistributions must keep the attribution in the `NOTICE` file (Section 4(d)). Work that builds on the method is asked to credit it as "value-source planning (Pitzer, 2026)".
