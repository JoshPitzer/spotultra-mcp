# A model that is not refreshable, the DirectQuery schedule, and data sources that cannot be listed

Status: implemented with offline tests.

Date: 2026-11-22.

## Problem

Three tools of the CLI server ([0026](0026-cli-server.md)) did not fit every storage mode a model can use:

- `refresh_model` sent a refresh to every model. A model that reads its data only in DirectQuery cannot be refreshed, and the CLI stops when a refresh does not end `Completed`.
- `configure_refresh_schedule` and `read_refresh_schedule` used only the refresh schedule's operations, `power-bi/182`/`109` and `181`/`108`. The corpus also holds the DirectQuery refresh schedule's operations, `power-bi/176`/`103` and `175`/`102`.
- `read_data_sources` stopped when `GetDatasources` (`power-bi/174`, `101` in My workspace) failed, before it read the item's connections (`fabric/353`), which binding needs.

## What the development tenant answered

Asked in the development tenant on 2026-11-22:

- A model the service reports with `isRefreshable` `false` (a model that reads its data only in DirectQuery) answers the refresh API with 415, "Invalid dataset. This API can only be called on a Model-based dataset", and answers queries without any refresh. A model with any import table, and a Direct Lake model, report `true` and refresh as usual.
- The refresh schedule (`power-bi/181`/`182`, and `108`/`109` in My workspace) works for every model with an import table and for a Direct Lake model; the DirectQuery schedule answers 400 there. A model reported not refreshable takes only the DirectQuery schedule (`power-bi/175`/`176`, and `102`/`103` in My workspace); `power-bi/181` answers 415 there.
- `options.allowPurgeData` is not needed on an update through `fabric/587`. `deploy_item` does not send it and is unchanged.

## Decision

1. **A model that is not refreshable.** `refresh_model` first reads the model with the operation `read_model` uses (`power-bi/164`, `93` in My workspace). When the model's `isRefreshable` is `false`, it sends no refresh, files no run, and the step is `completed` with `values.status` `NotRefreshable`. Otherwise it refreshes as before; that includes a model whose answer does not carry the member. A model that cannot be read fails the step with the tenant's error before anything is sent. The member, the value that means not refreshable and the status are `not_refreshable` (`member`, `value`, `status`) in `config/tools/refresh.json`.
2. **The DirectQuery schedule.** `configure_refresh_schedule` and `read_refresh_schedule` take an optional argument, `schedule`:
   - `refresh`, the default, uses the operations and the body of before.
   - `directquery` reads with `power-bi/175` (`102` in My workspace) and writes with `power-bi/176` (`103`). Its body is `value.days`, `value.times` and `value.localTimeZoneId`, from the same `days`, `time` and `timezone` arguments. It has no `enabled` and no `notifyOption`, which its contract does not take. `value.frequency` is not sent: Microsoft documents a request with days and times or with a frequency, not both.

   Either schedule is saved as the model's `refresh/schedule.json`. The argument's name is `schedule` in `arguments` of `config/operations/operations.json`. Its values and the read and write operations of each are `schedules` there, as `deploy_types` names a deploy's operations. The two new operations are `read_directquery_schedule` and `set_directquery_schedule`, checked at start like every other. The default is `default_schedule` in `config/tools/schedule.json`. The request is built as before and the write operation's slots decide what is sent, so the DirectQuery body leaves out what its operations have no slot for. An unknown value is refused with `input_invalid` before the step starts.

   The step's `handle` keeps `schedule` with the other arguments, so a status tool settles a change, or makes a read again, with the schedule the step names. The body that was sent, which the handle held as `schedule`, is now `sent_schedule`, because `schedule` is now the argument. It holds only the members the write operation takes, and the check after an interruption or an unread reply ([0030](0030-cli-change-with-an-unread-reply.md)) compares the days, times, `enabled` and time zone that it holds.

   The tool descriptions say to pass `directquery` for a model the service reports as not refreshable (`isRefreshable` false), which reads its data only in DirectQuery, that every other model, Direct Lake included, uses `refresh`, and that the service refuses the schedule a model does not take.
3. **Data sources that cannot be listed.** When `GetDatasources` fails, `read_data_sources` files the error at the data-source list's place (`data-sources/list.json`), as a failed read is filed, and then still reads and files the item's connections. The step is `completed` when the connections are read, and fails only when they cannot be read.

## Alternatives considered

- **Send the refresh and take the 415 as `NotRefreshable`.** Not taken: the refusal's text is not a contract, and the model's own answer says it before anything is sent.
- **Let the server choose the schedule from `isRefreshable`.** Not taken: it adds a read to every schedule call, and the CLI knows the model it wrote. The argument keeps the tool doing what it is asked.
- **A second pair of tools for the DirectQuery schedule.** Not taken: the arguments, the answer file and the status tools are the same.
- **Send `options.allowPurgeData` on every update.** Not taken: the tenant showed that it is not needed.

## Consequences

- `refresh_model` makes one more read, the model, before it reads the refresh history.
- A `refresh_model` step for a model that is not refreshable records no refresh id. If its work is interrupted before it ends, its status tool settles it as `failed` with `change_not_made`, as for any refresh that was never sent; nothing was sent, and calling the tool again completes it.
- For the Spotultra CLI, `NotRefreshable` arrives as `values.status` of a completed `refresh_model` step, where `Completed` arrives for a refresh, and `schedule` is one more argument a schedule step may give.
- The gateway's `servers/cli` topic names `schedule` and `NotRefreshable`.
- `packages/servers/cli/test/changes.test.mjs` covers a model reported refreshable, a model reported not refreshable in a workspace and in My workspace (nothing sent, no run filed), both schedules set and read back with each value of `schedule` and with none, in a workspace and in My workspace, and an interrupted DirectQuery schedule change settled from the DirectQuery schedule. `reads.test.mjs` covers both schedules read in each kind of workspace, an interrupted DirectQuery schedule read made again, a data-source list that fails while the item's connections are read and filed in each kind of workspace, and both reads failing. The tests use a fake tenant; the change has not been run against the tenant.

## Amended 2026-11-23: a model reported not refreshable is still sent its refresh

Point 1 sent nothing to a model whose `isRefreshable` is `false`. In the development tenant (Developer 6, R7 in the shared notes), a model with a Direct Lake on OneLake table and a DirectQuery table reported `isRefreshable` `false`. So `refresh_model` sent nothing, the Direct Lake table was never framed, and every query on it failed ("Cannot find table"). A refresh sent directly was accepted (202), ended `Completed`, and then every table answered. A model of DirectQuery tables only refuses the refresh, and its refresh-history read, with 415 ("This API can only be called on a Model-based dataset").

Point 1 now reads:
- When the model reports `isRefreshable` `false`, `refresh_model` reads no refresh history first. It records `last_refresh_id` as `null` and sends the refresh.
- If the service refuses it with the status `not_refreshable.refused_status` (415), nothing is filed and the step is `completed` with `values.status` `NotRefreshable`, as before.
- If the service accepts it, the step waits for it like any refresh. It finds the run by its `x-ms-request-id`, which also keeps it apart from the `DirectLakeFraming` entries the service writes on its own. It files the run and ends with its status.
- A 415 for a model reported refreshable is a failure, as any refusal is.

The tests in `changes.test.mjs` cover both answers, in a workspace and in My workspace. Proven in the development tenant on 2026-11-23, through fresh MCP processes on a build that contains this amendment:
- A DirectQuery-only model reported `isRefreshable` false. Its refresh was refused with 415, and the step completed `NotRefreshable` with no run.
- A Direct Lake on OneLake plus DirectQuery model also reported false. Its refresh was accepted, and the step completed `Completed`. The service then framed the Direct Lake table, which answered queries.
