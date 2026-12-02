#!/usr/bin/env node
import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { parseArguments } from "./arguments.js";
import { cliConfig } from "./config.js";
import { fill } from "../configuration/text.js";
import { corpusInspector, createApplication, createLocalAuthentication } from "../composition/application.js";
import { checkCorpus, setupCorpus, updateCorpus } from "../data/corpus.js";
import { UnknownLookupKind } from "../configuration/permissions.js";
import { loadSetupGuidance } from "../instructions/setup.js";
import { programFor } from "../instructions/pages.js";
import { dataHomeRequired, setupDataDirectory } from "../data/setup.js";
import { dataLocationState, dataLocationWarning, dataSourceLabel } from "../data/status.js";
import { cliRegistration, registerCli, unregisterCli } from "../data/cli-discovery.js";
import { cliCatalogStatus } from "../data/cli-install.js";
import { recordTenant } from "../data/tenant.js";
import { privateJsonEncoding, readJson, resourcePath } from "../configuration/files.js";
import { loadConfiguration, loadRuntimeSettings, saveAuthenticationProfile, saveDataLocation, saveTenant } from "../configuration/load.js";
import { appRequirements } from "../configuration/permissions.js";
import { statusReport } from "../onboarding/state.js";
import { errorResult } from "../server/create-server.js";
import { serverConfig } from "../server/config.js";
import { dataConfig } from "../data/config.js";
import { serveApplication } from "../transports/stdio/serve.js";

const { indent, line_end: lineEnd } = serverConfig.format;
const corpusStates = dataConfig.corpus.states;

let loginCommand = false;
try {
  const { root, manifest, settings } = await loadRuntimeSettings(import.meta.url);
  const arguments_ = parseArguments(process.argv.slice(cliConfig.launch.first_argument_index), settings.cli, settings.directory_lookup);
  loginCommand = arguments_.command === "login";
  if (arguments_.command === "help") process.stdout.write(fill(settings.help, { corpus_repository: settings.corpus.repository ?? settings.corpus.messages.no_default }));
  else if (arguments_.command === "onboarding") process.stdout.write(await loadSetupGuidance(import.meta.url, arguments_.section));
  else if (arguments_.command === "app_requirements") {
    const requirements = appRequirements(await readJson(resourcePath(root, (manifest.spotultra as JsonObject).setup_permissions)));
    process.stdout.write(`${JSON.stringify(requirements, null, indent)}${lineEnd}`);
  }
  else {
    const configuration = await loadConfiguration(import.meta.url, arguments_.configuration);
    if (arguments_.command !== "setup" && configuration.data_location_invalid) process.stderr.write(`${JSON.stringify(dataLocationWarning(configuration))}${lineEnd}`);
    if (arguments_.command === "setup") {
      const source = dataSourceLabel(configuration);
      if (configuration.data_home === undefined || configuration.data_source === "record" || source === undefined) throw dataHomeRequired(settings.data_messages);
      privateJsonEncoding();
      const reply = await setupDataDirectory({
        root: configuration.data_home,
        source,
        settings: settings.data,
        messages: settings.data_messages,
        servers: Object.keys(settings.authored_servers),
      });
      await saveDataLocation(configuration, reply.data_root);
      await recordTenant(configuration, reply.data_root, configuration.profile.authentication?.tenant_id);
      const corpus = await setupCorpus({
        data_root: reply.data_root,
        directory: settings.data.corpus_directory,
        ...(configuration.corpus_repository === undefined ? {} : { repository: configuration.corpus_repository }),
        repository_explicit: configuration.corpus_repository_explicit,
        ...(configuration.corpus_ref === undefined ? {} : { ref: configuration.corpus_ref }),
        update: arguments_.update_corpus,
        program: programFor(configuration),
        settings: settings.corpus,
        inspector: corpusInspector,
      }).catch((error: unknown): JsonObject => ({ state: corpusStates.failed, ...errorResult(error) }));
      const corpusReady = corpus.error === undefined && [corpusStates.installed, corpusStates.updated, corpusStates.current, corpusStates.left_alone].includes(String(corpus.state));
      process.stdout.write(`${JSON.stringify({ ...reply, setup_complete: corpusReady, setup_state: corpusReady ? dataConfig.corpus.setup_states.complete : dataConfig.corpus.setup_states.partial, source, recorded_in: configuration.data_location_path, corpus }, null, indent)}${lineEnd}`);
      if (!corpusReady) process.exitCode = 1;
    } else if (arguments_.command === "corpus_check" || arguments_.command === "corpus_update") {
      const maintain = arguments_.command === "corpus_check" ? checkCorpus : updateCorpus;
      const reply = await maintain({ configuration, program: programFor(configuration), inspector: corpusInspector });
      process.stdout.write(`${JSON.stringify(reply, null, indent)}${lineEnd}`);
      if (reply.error !== undefined || reply.state === corpusStates.not_installed || reply.state === corpusStates.not_managed) process.exitCode = 1;
    } else if (arguments_.command === "cli_register") {
      const cli = await registerCli(configuration, arguments_.cli_executable);
      process.stdout.write(`${JSON.stringify({ state: "registered", ...cli }, null, indent)}${lineEnd}`);
    } else if (arguments_.command === "cli_unregister") {
      await unregisterCli(configuration);
      process.stdout.write(`${JSON.stringify({ state: "unregistered" }, null, indent)}${lineEnd}`);
    } else if (arguments_.command === "cli_status") {
      const [registration, catalog] = await Promise.all([
        cliRegistration(configuration),
        dataLocationState(configuration).then((location) => cliCatalogStatus(configuration, location)),
      ]);
      process.stdout.write(`${JSON.stringify({ registration, catalog }, null, indent)}${lineEnd}`);
    } else if (arguments_.command === "tenant_set") {
      const tenantId = configuration.authentication.tenant_id!;
      privateJsonEncoding();
      const previous = await saveTenant(configuration, tenantId);
      await recordTenant(configuration, (await dataLocationState(configuration)).data_root, tenantId);
      const variable = configuration.settings.environment.tenant_id;
      const overridden = process.env[variable] !== undefined && process.env[variable] !== "" && process.env[variable] !== tenantId;
      process.stdout.write(`${JSON.stringify({
        state: cliConfig.tenant.saved,
        tenant_id: tenantId,
        ...(previous === undefined || previous === tenantId ? {} : { previous_tenant_id: previous }),
        profile: configuration.profile_path,
        ...(overridden ? { warning: fill(cliConfig.tenant.overridden, { variable }) } : {}),
        next: cliConfig.tenant.next,
      }, null, indent)}${lineEnd}`);
    } else if (arguments_.command === "serve") {
      const application = await createApplication(configuration, () => loadConfiguration(import.meta.url, arguments_.configuration));
      try {
        serveApplication(configuration, application);
      } catch (error) {
        await application.close();
        throw error;
      }
      if (process.stdin.isTTY) process.stderr.write(`${settings.cli.messages.waiting}${lineEnd}`);
    } else {
      const authentication = createLocalAuthentication(configuration);
      let reply;
      if (arguments_.command === "login") {
        reply = await authentication.login({
          consent: arguments_.consent,
          ...(arguments_.resource ? { resource: arguments_.resource } : {}),
        });
        await saveAuthenticationProfile(configuration);
        await recordTenant(configuration, (await dataLocationState(configuration)).data_root, configuration.authentication.tenant_id);
      } else if (arguments_.command === "status") reply = await statusReport(configuration, authentication, corpusInspector);
      else reply = await authentication.logout();
      process.stdout.write(`${JSON.stringify(reply, null, indent)}${lineEnd}`);
    }
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify(errorResult(error instanceof UnknownLookupKind ? new GatewayError(cliConfig.errors.argument_invalid, error.message) : error))}${lineEnd}`);
  process.exitCode = 1;
  if (loginCommand) process.exit(1);
}
