#!/usr/bin/env node
import { parseArguments } from "./arguments.js";
import { createApplication, createLocalAuthentication } from "../composition/application.js";
import { dataHomeRequired, setupDataDirectory } from "../data/setup.js";
import { dataLocationWarning, dataSourceLabel, dataStatus } from "../data/status.js";
import { loadConfiguration, loadRuntimeSettings, saveAuthenticationProfile, saveDataLocation } from "../configuration/load.js";
import { errorResult } from "../server/create-server.js";
import { serveApplication } from "../transports/stdio/serve.js";

let loginCommand = false;
try {
  const { settings } = await loadRuntimeSettings(import.meta.url);
  const arguments_ = parseArguments(process.argv.slice(2), settings.cli);
  loginCommand = arguments_.command === "login";
  if (arguments_.command === "help") process.stdout.write(settings.help);
  else {
    const configuration = await loadConfiguration(import.meta.url, arguments_.configuration);
    if (arguments_.command !== "setup" && configuration.data_location_invalid) process.stderr.write(`${JSON.stringify(dataLocationWarning(configuration))}\n`);
    if (arguments_.command === "setup") {
      const source = dataSourceLabel(configuration);
      if (configuration.data_home === undefined || configuration.data_source === "record" || source === undefined) throw dataHomeRequired(settings.data_messages);
      const reply = await setupDataDirectory({
        root: configuration.data_home,
        source,
        settings: settings.data,
        messages: settings.data_messages,
        servers: Object.keys(settings.authored_servers),
      });
      await saveDataLocation(configuration, reply.data_root);
      process.stdout.write(`${JSON.stringify({ ...reply, source, recorded_in: configuration.data_location_path }, null, 2)}\n`);
    } else if (arguments_.command === "serve") {
      const application = await createApplication(configuration);
      try {
        serveApplication(configuration, application);
      } catch (error) {
        await application.close();
        throw error;
      }
      if (process.stdin.isTTY) process.stderr.write(`${settings.cli.messages.waiting}\n`);
    } else {
      const authentication = createLocalAuthentication(configuration);
      let reply;
      if (arguments_.command === "login") {
        reply = await authentication.login({
          consent: arguments_.consent,
          ...(arguments_.resource ? { resource: arguments_.resource } : {}),
        });
        await saveAuthenticationProfile(configuration);
      } else if (arguments_.command === "status") reply = { data: await dataStatus(configuration), authentication: await authentication.status() };
      else reply = await authentication.logout();
      process.stdout.write(`${JSON.stringify(reply, null, 2)}\n`);
    }
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify(errorResult(error))}\n`);
  process.exitCode = 1;
  if (loginCommand) process.exit(1);
}
