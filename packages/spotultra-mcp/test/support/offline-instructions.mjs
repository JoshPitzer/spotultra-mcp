import { searchTool } from "../../dist/server/instructions.js";

const unused = async () => { throw new Error("offline instructions reached the gateway"); };

export function offlineInstructions(configuration) {
  const { arguments: names, modes } = configuration.settings.instructions_files;
  const search = searchTool(configuration, { operations: unused, search: unused, describe: unused }, (reply) => reply);
  return (request) => search({ [names.mode]: modes.servers, ...request });
}
