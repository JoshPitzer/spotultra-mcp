import { createApplication } from "../composition/application.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { serveApplication } from "../transports/stdio/serve.js";

export async function serveCommand(configuration: ApplicationConfiguration, reload: () => Promise<ApplicationConfiguration>, started: () => void): Promise<void> {
  const application = await createApplication(configuration, reload);
  try {
    serveApplication(configuration, application);
  } catch (error) {
    await application.close();
    throw error;
  }
  started();
}
