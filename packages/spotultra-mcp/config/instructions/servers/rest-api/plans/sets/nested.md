The confirmation groups every target by outer record and is the user's yes to all of them, never yours.

Two inputs of one goal operation may each take a `set` when the list of one is read under the records of the other: every role assignment of a person in every workspace, every report of every workspace. Answer both inputs with `set`; the order does not matter.

`"g1/path_parameters:workspaceId":{"from":"person","said":"every workspace","set":"all"}` with `"g1/path_parameters:workspaceRoleAssignmentId":{"from":"person","said":"remove kelly@example.com","set":{"where":{"principal.userDetails.userPrincipalName":"kelly@example.com"}}}`

- The plan's `set` names the inner set and, under `read_for_each_record_of`, the outer one. The goal operations repeat once for each inner record.
- The run reads the outer list once, then the inner list once for each outer record, and applies the inner conditions. An outer record with no matching inner record contributes nothing; that is not an error. No match under any outer record is an empty set, and nothing is sent.
- The confirmation groups the targets by outer record, with the count in each group and the total, and each target with the fields its list is shown by. Each list shows at most 50 entries; `group_count` and each group's `count` say how many there are. When a list returns only what the signed-in account can access, the confirmation says so under `scope`, naming the lists: "every workspace" means every workspace that account can see.
- Writes run one record at a time across all groups and stop at the first that does not complete. All groups stay in the same run. Continue that run if it pauses between batches.
- It costs one read per outer record. A run that pauses with `read_budget`, or on its time budget, is continued with `continue`; nothing is read twice. An inner read the service refuses for one outer record stops the whole run before anything is written, and names that record: narrow the outer set to the records the account may read.
- Refused with `plan_set_limit`: two sets that are not one inside the other, a third set, a set that fills a list input next to another set, and an inner set with a condition on another list (a `match` on an identity condition, or a `child_list` condition). Name the outer record instead, or plan each as its own run.
