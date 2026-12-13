Think of the operation that fulfils the user's request, and give its seven dimensions as a list of exactly seven values, in this order. Give exactly one value for each dimension. Use the definition, and use the default where nothing applies.

```json
{"dimensions":[<action>,<resource>,<part>,<parent>,<scope>,<selection>,<access>],"limit":10}
```

| Position | Dimension | Question | Definition | Default |
|---|---|---|---|---|
| 1 | `action` | What is done to it? | The verb practitioners use for the effect, including what it is assigned or bound to. Not the HTTP method, and not a step's resource: checking an export's status is get on the export. | None: always give one. |
| 2 | `resource` | What thing does it act on? | The most specific thing the operation addresses that has its own identity, meaning its own ID, named as practitioners name it. If what it acts on has no ID of its own, it is not the resource: the resource is the thing with an ID that it belongs to, and what it acts on goes in part. Not a property, setting or representation of that thing, and not its owner. Name it by itself: the name of what it belongs to goes in parent, not here. | None: always give one. |
| 3 | `part` | Which part of it? | The property, setting, content, state or representation of the resource that the operation reads, changes or produces, when that part has no ID of its own. Not a child thing with its own ID: that is the resource. | `whole` |
| 4 | `parent` | What does it belong to? | The thing with its own ID directly above the resource, below the scope. Not the scope (workspace, app, tenant), and not something it's assigned or bound to. | `null` |
| 5 | `scope` | Where is it addressed? | The outermost container the operation is addressed within. Not the caller's access: an admin call can still address one workspace. | None: always give one. |
| 6 | `selection` | Which of them? | A restriction or reach that the operation itself applies to the instances it covers, beyond plain one or all. Not an optional filter, and not paging. | `null` |
| 7 | `access` | As whom? | Whether the operation belongs to the administrator APIs, and which administrator, or to the regular APIs any authorized user calls. Not the scope, not the sign-in method, and not which product's API. | `user` |

- Each value is text or JSON `null`. `null` means the operation has no value for that dimension, and matches only operations that have none.
- Values are lowercase, at most 4 words, and no IDs or names of particular items. Case and plurals are ignored.
- A list that is not exactly seven values is refused.
- A value that is blank, has no words, or is neither text nor `null` is left out of the search and listed in `values_not_used`. The other dimensions still rank the results.
- Operations closest to your seven values come first. A value sharing some words with an operation's value counts partly. Operations slightly less close still show, after them.
- The reply's `dimensions` shows each position under its dimension's name, so you can see how each value was read.
- A value in `values_in_no_operation` shares no word with any operation's value for that dimension: change it.
- No fit: change the least certain dimension, or set `effect`, `provider` or `domain`. If a filtered listing still gives no fit, report what remains unverified.
- Omit it to list everything the filters keep.
