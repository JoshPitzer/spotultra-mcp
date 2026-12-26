import { completed, connectionHandlers, items, listHandlers, namedConnections, stages } from "../fixtures/chains.mjs";
import { goal, setup } from "./run-scenarios.mjs";

export async function chosen(where, records) {
  const { view: pending, invoker, names } = await connectionsBy(where, records);
  return { pending, invoker, names };
}

export async function connectionsBy(where, records) {
  const { invoker, start, call } = setup(connectionHandlers({ "fabric/70": () => completed({ value: records }) }));
  const view = await start(goal(["fabric/71"]), { "g1/path_parameters:connectionId": { set: { where } } });
  return { view, invoker, call, names: view.confirmation?.set.targets.map((target) => target.name) };
}

export async function itemsBy(where, records = items) {
  const { invoker, start, call } = setup(listHandlers({ "fabric/2": (values) => completed({ value: records.filter((item) => values["query:type"] === undefined || item.type === values["query:type"]) }), "fabric/3": () => completed(null), "fabric/94": () => completed({ value: [{ id: "tag-fin", displayName: "Finance" }, { id: "tag-oth", displayName: "Other" }] }) }));
  const view = await start(goal(["fabric/3"]), { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/body:items": { set: { where } } });
  return { view, invoker, call, names: view.confirmation?.set.targets.map((target) => target.name) };
}

export async function workspacesBy(where, records) {
  const { invoker, start, call } = setup(listHandlers({ "fabric/1": () => completed({ value: records }), "fabric/22": () => completed(null) }));
  const view = await start(goal(["fabric/22"]), { "g1/path_parameters:workspaceId": { set: { where } } });
  return { view, invoker, call, ids: view.confirmation?.set.targets.map((target) => target.id) };
}

export function deleteHandlers(failing, records, outcome) {
  return listHandlers({ "power-bi/11": () => completed({ value: records }), "power-bi/12": (values) => failing.includes(values["path:reportId"]) ? outcome : completed(null) });
}

export const release = {
  "g1/body:displayName": { value: "Release" },
  "g2/body:workspaceId": { match: { displayName: "ABC" } },
  "g2/path_parameters:stageId": { match: { displayName: "Test" } },
};

export function pipelineHandlers(overrides = {}) {
  return listHandlers({ "fabric/8": () => completed({ id: "p-new", displayName: "Release" }), "fabric/9": () => completed({ value: stages }), "fabric/10": () => completed(null), ...overrides });
}

export function archiveHandlers(overrides = {}) {
  return listHandlers({ "fabric/6": () => completed({ id: "f-new", displayName: "Archive" }), "fabric/3": () => completed(null), "fabric/7": () => completed(null), ...overrides });
}

export const namedHandlers = (records = structuredClone(namedConnections)) => connectionHandlers({ "fabric/70": () => completed({ value: records }) });
