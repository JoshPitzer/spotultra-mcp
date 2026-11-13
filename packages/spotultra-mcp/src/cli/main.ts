#!/usr/bin/env node
import { parseArguments } from "./arguments.js";
import { createApplication, createLocalAuthentication } from "../composition/application.js";
import { setupDataDirectory } from "../data/setup.js";
import { loadConfiguration, saveAuthenticationProfile } from "../configuration/load.js";
import { errorResult } from "../server/create-server.js";
import { serveApplication } from "../transports/stdio/serve.js";

let loginCommand = false;
try {
  const arguments_ = parseArguments(process.argv.slice(2));
  loginCommand = arguments_.command === "login";
  const configuration = await loadConfiguration(import.meta.url, arguments_.configuration);
  if (arguments_.command === "help") process.stdout.write(configuration.settings.help);
  else if (arguments_.command === "setup") {
    const reply = await setupDataDirectory({
      root: configuration.data_home,
      settings: configuration.settings.data,
      servers: Object.keys(configuration.settings.authored_servers),
    });
    process.stdout.write(`${JSON.stringify(reply, null, 2)}\n`);
  } else if (arguments_.command === "serve") {
    const application = await createApplication(configuration);
    try {
      serveApplication(configuration, application);
    } catch (error) {
      await application.close();
      throw error;
    }
  } else {
    const authentication = createLocalAuthentication(configuration);
    let reply;
    if (arguments_.command === "login") {
      reply = await authentication.login({
        consent: arguments_.consent,
        ...(arguments_.resource ? { resource: arguments_.resource } : {}),
      });
      await saveAuthenticationProfile(configuration);
    } else if (arguments_.command === "status") reply = await authentication.status();
    else reply = await authentication.logout();
    process.stdout.write(`${JSON.stringify(reply, null, 2)}\n`);
  }
} catch (error) {
  process.stderr.write(`${JSON.stringify(errorResult(error))}\n`);
  process.exitCode = 1;
  if (loginCommand) process.exit(1);
}
