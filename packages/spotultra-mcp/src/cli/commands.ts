import { fill } from "../configuration/text.js";
import { createLocalAuthentication } from "../composition/application.js";
import { corpusInspector } from "../composition/corpus.js";
import { checkCorpus, updateCorpus } from "../data/corpus.js";
import { loadSetupGuidance } from "../onboarding/guidance.js";
import { programFor } from "../shared/launcher.js";
import { setupCommand } from "./setup-command.js";
import { loginCommand as runLoginCommand } from "./login-command.js";
import { dataLocationWarning } from "../presentation/data-status.js";
import { dataLocationState } from "../data/status.js";
import { cliRegistration, registerCli, unregisterCli } from "../data/cli-registration.js";
import { cliCatalogStatus } from "../data/cli-install.js";
import { setTenant } from "../data/tenant.js";
import { checkClientId, defaultStateHome, loadPublishedPermissions, loadSetupPermissions, type loadRuntimeSettings } from "../configuration/load.js";
import { appRequirements } from "../configuration/permissions.js";
import { statusReport } from "../onboarding/state.js";
import { appConsent } from "../onboarding/consent.js";
import { appCheck, appCheckCommand, readAppDefinition } from "../onboarding/app-check.js";
import { selftest } from "../onboarding/selftest.js";
import { selftestConfig } from "../onboarding/config.js";
import { presentationConfig } from "../presentation/config.js";
import { dataConfig } from "../data/config.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import type { Arguments } from "./arguments.js";

const { indent, line_end: lineEnd } = presentationConfig.format;
const corpusStates = dataConfig.corpus.states;

interface CommandResult {
  readonly output: string;
  readonly exitCode?: 1;
}

function jsonResult(reply: unknown, failed = false): CommandResult {
  return { output: `${JSON.stringify(reply, null, indent)}${lineEnd}`, ...(failed ? { exitCode: 1 } : {}) };
}

export function configurationWarning(configuration: ApplicationConfiguration, arguments_: Arguments): string | undefined {
  return arguments_.command !== "setup" && configuration.data_location_invalid ? `${JSON.stringify(dataLocationWarning(configuration))}${lineEnd}` : undefined;
}

type CommandRuntime = Awaited<ReturnType<typeof loadRuntimeSettings>>;

async function runAppCheck(runtime: CommandRuntime, arguments_: Arguments, program: string): Promise<CommandResult> {
  const { root, files, settings } = runtime;
  if (arguments_.configuration.client_id !== undefined) {
    await checkClientId(root, files, arguments_.configuration.client_id);
    return jsonResult(appCheckCommand(arguments_.configuration.client_id, program));
  }
  const reply = appCheck(await loadSetupPermissions(root, files), await loadPublishedPermissions(root, files), await readAppDefinition(arguments_.file), settings.directory_lookup.permissions, program);
  return jsonResult(reply, reply.state === "incompatible");
}

export async function runtimeCommand(entry: string, runtime: CommandRuntime, arguments_: Arguments, program: string): Promise<CommandResult | undefined> {
  const { root, files, settings } = runtime;
  if (arguments_.command === "help") return { output: fill(settings.help, { program, corpus_repository: settings.corpus.repository ?? settings.corpus.messages.no_default, state_home_default: defaultStateHome(settings) ?? settings.cli.messages.state_home_unavailable }) };
  else if (arguments_.command === "onboarding") return { output: await loadSetupGuidance(entry, arguments_.section) };
  else if (arguments_.command === "app_requirements") return jsonResult(appRequirements(await loadSetupPermissions(root, files), await loadPublishedPermissions(root, files)));
  else if (arguments_.command === "app_check") return runAppCheck(runtime, arguments_, program);
  return undefined;
}

async function runSetup(configuration: ApplicationConfiguration, arguments_: Arguments, program: string): Promise<CommandResult> {
  const outcome = await setupCommand(configuration, arguments_, program);
  return jsonResult(outcome.reply, !outcome.complete);
}

async function runCorpusMaintenance(configuration: ApplicationConfiguration, command: Arguments["command"]): Promise<CommandResult> {
  const maintain = command === "corpus_check" ? checkCorpus : updateCorpus;
  const reply = await maintain({ configuration, program: programFor(configuration), inspector: corpusInspector(configuration.settings) });
  return jsonResult(reply, reply.error !== undefined || reply.state === corpusStates.not_installed || reply.state === corpusStates.not_managed);
}

async function runCliRegistration(configuration: ApplicationConfiguration, arguments_: Arguments): Promise<CommandResult> {
  if (arguments_.command === "cli_register") {
    const cli = await registerCli(configuration, arguments_.cli_executable);
    return jsonResult({ state: "registered", ...cli });
  }
  if (arguments_.command === "cli_unregister") {
    await unregisterCli(configuration);
    return jsonResult({ state: "unregistered" });
  }
  const [registration, catalog] = await Promise.all([
    cliRegistration(configuration),
    dataLocationState(configuration).then((location) => cliCatalogStatus(configuration, location)),
  ]);
  return jsonResult({ registration, catalog });
}

async function runAppConsent(configuration: ApplicationConfiguration): Promise<CommandResult> {
  const reply = await appConsent(configuration, createLocalAuthentication(configuration));
  return jsonResult(reply, reply.state === "incomplete");
}

async function runSelftest(configuration: ApplicationConfiguration): Promise<CommandResult> {
  const reply = await selftest(configuration);
  return jsonResult(reply, reply.state !== selftestConfig.states.pass);
}

async function runAuthentication(configuration: ApplicationConfiguration, arguments_: Arguments): Promise<CommandResult> {
  const authentication = createLocalAuthentication(configuration);
  let reply;
  if (arguments_.command === "login") reply = await runLoginCommand(configuration, authentication, arguments_);
  else if (arguments_.command === "status") reply = await statusReport(configuration, authentication, corpusInspector(configuration.settings));
  else reply = await authentication.logout();
  return jsonResult(reply);
}

export async function configuredCommand(configuration: ApplicationConfiguration, arguments_: Arguments, program: string): Promise<CommandResult> {
  if (arguments_.command === "setup") return runSetup(configuration, arguments_, program);
  if (arguments_.command === "corpus_check" || arguments_.command === "corpus_update") return runCorpusMaintenance(configuration, arguments_.command);
  if (arguments_.command === "cli_register" || arguments_.command === "cli_unregister" || arguments_.command === "cli_status") return runCliRegistration(configuration, arguments_);
  if (arguments_.command === "tenant_set") return jsonResult(await setTenant(configuration, configuration.authentication.tenant_id!));
  if (arguments_.command === "app_consent") return runAppConsent(configuration);
  if (arguments_.command === "selftest") return runSelftest(configuration);
  return runAuthentication(configuration, arguments_);
}
