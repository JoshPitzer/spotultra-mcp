import type { JsonObject } from "@spotultra/gateway-core";
import { corpusInspector } from "../composition/corpus.js";
import { privateJsonEncoding } from "../configuration/json.js";
import { recordedDataRoot, saveDataLocation } from "../configuration/data-location.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { registeredLauncher } from "../data/cli-registration.js";
import { dataConfig } from "../data/config.js";
import { setupCorpus } from "../data/corpus.js";
import { relocate } from "../presentation/relocation.js";
import { dataHomeRequired, setupDataDirectory } from "../data/setup.js";
import { dataSourceLabel } from "../data/status.js";
import { findLongPathRisk } from "../data/long-paths.js";
import { localSystem } from "../data/system.js";
import { findSyncFolder, syncFolderAllowed } from "../data/sync-notice.js";
import { recordTenant } from "../data/tenant.js";
import { programFor } from "../shared/launcher.js";
import { syncFolderRefusal, syncFolderWarning } from "../presentation/sync-notice.js";
import { longPathWarning } from "../presentation/long-paths.js";
import { errorResult } from "../presentation/error-result.js";
import type { Arguments } from "./arguments.js";

const corpusStates = dataConfig.corpus.states;

interface SetupOutcome {
  readonly reply: JsonObject;
  readonly complete: boolean;
}

export async function setupCommand(configuration: ApplicationConfiguration, arguments_: Arguments, program: string): Promise<SetupOutcome> {
  const settings = configuration.settings;
  const source = dataSourceLabel(configuration);
  if (configuration.data_home === undefined || configuration.data_source === "record" || source === undefined) throw dataHomeRequired(settings.data_messages, program);
  privateJsonEncoding();
  const launcher = programFor(configuration);
  const notice = { data_root: configuration.data_home, program: launcher, flags: settings.cli.flags };
  const finding = await findSyncFolder(notice);
  if (finding !== undefined && !syncFolderAllowed(arguments_.allow_sync_folder)) throw syncFolderRefusal(finding, notice, localSystem.platform);
  const cli = await registeredLauncher(configuration);
  const relocation = await relocate({
    from: await recordedDataRoot(configuration),
    to: configuration.data_home,
    record: configuration.data_location_path,
    program: launcher,
    choice: arguments_.relocation,
    layout: settings.data,
    flags: settings.cli.flags,
    reasons: settings.data_messages.reasons,
    ...(cli === undefined ? {} : { cli }),
  });
  const reply = await setupDataDirectory({
    root: configuration.data_home,
    source,
    settings: settings.data,
    messages: settings.data_messages,
    servers: Object.keys(settings.authored_servers),
  });
  const longPaths = await findLongPathRisk({ ...notice, data_root: reply.data_root });
  const warnings = [...finding === undefined ? [] : [syncFolderWarning(finding, notice, localSystem.platform)], ...longPaths === undefined ? [] : [longPathWarning(longPaths, notice)]];
  await saveDataLocation(configuration, reply.data_root);
  await recordTenant(configuration, reply.data_root, configuration.profile.authentication?.tenant_id);
  const corpus = await setupCorpus({
    data_root: reply.data_root,
    directory: settings.data.corpus_directory,
    ...(configuration.corpus_repository === undefined ? {} : { repository: configuration.corpus_repository }),
    repository_explicit: configuration.corpus_repository_explicit,
    ...(configuration.corpus_ref === undefined ? {} : { ref: configuration.corpus_ref }),
    update: arguments_.update_corpus,
    program: launcher,
    settings: settings.corpus,
    inspector: corpusInspector(configuration.settings),
  }).catch((error: unknown): JsonObject => ({ state: corpusStates.failed, ...errorResult(error) }));
  const complete = corpus.error === undefined && [corpusStates.installed, corpusStates.updated, corpusStates.current, corpusStates.left_alone].includes(String(corpus.state));
  return {
    complete,
    reply: {
      ...reply,
      servers: [...reply.servers],
      setup_complete: complete,
      setup_state: complete ? dataConfig.corpus.setup_states.complete : dataConfig.corpus.setup_states.partial,
      source,
      recorded_in: configuration.data_location_path,
      ...(relocation.moved === undefined ? {} : { moved: relocation.moved }),
      ...(relocation.previous_data_root === undefined ? {} : { previous_data_root: relocation.previous_data_root }),
      ...(warnings.length === 0 ? {} : { warnings }),
      corpus,
    },
  };
}
