#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import type { JsonObject } from "@spotultra/gateway-core";
import { parseArguments } from "./arguments.js";
import { cliConfig } from "./config.js";
import { fill } from "../configuration/text.js";
import { corpusInspector, createApplication, createLocalAuthentication } from "../composition/application.js";
import { checkCorpus, updateCorpus } from "../data/corpus.js";
import { loadSetupGuidance } from "../instructions/setup.js";
import { launcherFor } from "../instructions/launcher.js";
import { programFor } from "../instructions/pages.js";
import { setupCommand } from "./setup-command.js";
import { dataLocationState, dataLocationWarning } from "../data/status.js";
import { cliRegistration, registerCli, unregisterCli } from "../data/cli-discovery.js";
import { cliCatalogStatus } from "../data/cli-install.js";
import { recordTenant, setTenant } from "../data/tenant.js";
import { checkClientId, defaultStateHome, loadConfiguration, loadListChoices, loadPublishedPermissions, loadRuntimeSettings, loadSetupPermissions, saveAuthenticationProfile } from "../configuration/load.js";
import { appRequirements } from "../configuration/permissions.js";
import { statusReport } from "../onboarding/state.js";
import { appConsent } from "../onboarding/consent.js";
import { appCheck, appCheckCommand, readAppDefinition } from "../onboarding/app-check.js";
import { selftest } from "../onboarding/selftest.js";
import { selftestConfig } from "../onboarding/config.js";
import { errorResult } from "../presentation/error-result.js";
import { presentationConfig } from "../presentation/config.js";
import { dataConfig } from "../data/config.js";
import { serveApplication } from "../transports/stdio/serve.js";

const { indent, line_end: lineEnd } = presentationConfig.format;
const corpusStates = dataConfig.corpus.states;

let loginCommand = false;
try {
  const { root, files, settings } = await loadRuntimeSettings(import.meta.url);
  const program = launcherFor(settings, fileURLToPath(import.meta.url));
  const arguments_ = parseArguments(process.argv.slice(cliConfig.launch.first_argument_index), settings.cli, await loadListChoices(root, files, settings), program);
  loginCommand = arguments_.command === "login";
  if (arguments_.command === "help") process.stdout.write(fill(settings.help, { program, corpus_repository: settings.corpus.repository ?? settings.corpus.messages.no_default, state_home_default: defaultStateHome(settings) ?? settings.cli.messages.state_home_unavailable }));
  else if (arguments_.command === "onboarding") process.stdout.write(await loadSetupGuidance(import.meta.url, arguments_.section));
  else if (arguments_.command === "app_requirements") process.stdout.write(`${JSON.stringify(appRequirements(await loadSetupPermissions(root, files), await loadPublishedPermissions(root, files)), null, indent)}${lineEnd}`);
  else if (arguments_.command === "app_check" && arguments_.configuration.client_id !== undefined) {
    await checkClientId(root, files, arguments_.configuration.client_id);
    process.stdout.write(`${JSON.stringify(appCheckCommand(arguments_.configuration.client_id, program), null, indent)}${lineEnd}`);
  } else if (arguments_.command === "app_check") {
    const reply = appCheck(await loadSetupPermissions(root, files), await loadPublishedPermissions(root, files), await readAppDefinition(arguments_.file), settings.directory_lookup.permissions, program);
    process.stdout.write(`${JSON.stringify(reply, null, indent)}${lineEnd}`);
    if (reply.state === "incompatible") process.exitCode = 1;
  } else {
    const configuration = await loadConfiguration(import.meta.url, arguments_.configuration);
    if (arguments_.command !== "setup" && configuration.data_location_invalid) process.stderr.write(`${JSON.stringify(dataLocationWarning(configuration))}${lineEnd}`);
    if (arguments_.command === "setup") {
      const outcome = await setupCommand(configuration, arguments_, program);
      process.stdout.write(`${JSON.stringify(outcome.reply, null, indent)}${lineEnd}`);
      if (!outcome.complete) process.exitCode = 1;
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
      process.stdout.write(`${JSON.stringify(await setTenant(configuration, configuration.authentication.tenant_id!), null, indent)}${lineEnd}`);
    } else if (arguments_.command === "app_consent") {
      const reply = await appConsent(configuration, createLocalAuthentication(configuration));
      process.stdout.write(`${JSON.stringify(reply, null, indent)}${lineEnd}`);
      if (reply.state === "incomplete") process.exitCode = 1;
    } else if (arguments_.command === "selftest") {
      const reply = await selftest(configuration);
      process.stdout.write(`${JSON.stringify(reply, null, indent)}${lineEnd}`);
      if (reply.state !== selftestConfig.states.pass) process.exitCode = 1;
    } else if (arguments_.command === "serve") {
      const application = await createApplication(configuration, () => loadConfiguration(import.meta.url, arguments_.configuration));
      try {
        serveApplication(configuration, application);
      } catch (error) {
        await application.close();
        throw error;
      }
      if (process.stdin.isTTY) process.stderr.write(`${fill(settings.cli.messages.waiting, { program })}${lineEnd}`);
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
  process.stderr.write(`${JSON.stringify(errorResult(error))}${lineEnd}`);
  process.exitCode = 1;
  if (loginCommand) process.exit(1);
}
