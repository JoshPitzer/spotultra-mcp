Think of the operation that fulfils the user's request, and give its seven dimensions as a list of exactly seven values, in this order. Give exactly one value for each dimension. Use the definition, and use the default where nothing applies.

```json
{"dimensions":[<action>,<resource>,<part>,<parent>,<scope>,<selection>,<access>],"limit":10}
```

| Position | Dimension | Question | Definition | Default |
|---|---|---|---|---|
| 1 | `action` | What is done to it? | The practitioner's verb for the effect, including what it is assigned or bound to; not the HTTP method. Checking an export's status is get on the export. | None: always give one. |
| 2 | `resource` | What thing does it act on? | The most specific thing it acts on that has its own ID, named as practitioners name it: a report, a role assignment, a table, a job instance. Its definition, properties, settings, content or state is part; what it belongs to is parent; the container it is addressed in is scope. | None: always give one. |
| 3 | `part` | Which part of it? | What it reads, changes or produces of the resource that has no ID of its own: its definition, properties, settings, content or state, such as a report's definition. Anything with its own ID, such as a role assignment or a table, is the resource. | `whole` |
| 4 | `parent` | What does it belong to? | The thing with its own ID directly above the resource and below the scope, such as the `<parent>` of a `<resource>`. Not the scope, and not something it is assigned or bound to. | `null` |
| 5 | `scope` | Where is it addressed? | The outermost container it is addressed within, such as tenant, workspace or app. Not the caller's access: an admin call can still address one workspace. | None: always give one. |
| 6 | `selection` | Which of them? | A restriction or reach the operation itself applies to what it covers, beyond plain one or all, such as accessible to caller. Not an optional filter, and not paging. | `null` |
| 7 | `access` | As whom? | The administrator APIs, and which administrator, or the regular APIs any authorized user calls. Not the scope, the sign-in method or the product. | `user` |

- Each value is text or JSON `null`. `null` means the operation has no value for that dimension, and matches only operations that have none.
- Values are lowercase, at most 4 words, and no IDs or names of particular items. Case and plurals are ignored.
- A list that is not exactly seven values is refused.
- A value that is blank, has no words, or is neither text nor `null` is left out of the search and listed in `values_not_used`. The other dimensions still rank the results.
- Operations closest to your seven values come first. A value sharing some words with an operation's value counts partly. Operations slightly less close still show, after them.
- The reply's `dimensions` shows each position under its dimension's name, so you can see how each value was read.
- A value in `values_in_no_operation` shares no word with any operation's value for that dimension: change it.
- No fit: change the least certain dimension, or set `effect`, `provider` or `domain`. If a filtered listing still gives no fit, report what remains unverified.
- Omit it to list everything the filters keep.
