import { execFile } from "node:child_process";
import { refusal } from "@spotultra/gateway-core";
import { authenticationConfig } from "./config.js";
import type { AuthenticationInput } from "./types.js";

const { errors } = authenticationConfig;

export async function openBrowser(input: AuthenticationInput, url: string): Promise<void> {
  const target = new URL(url);
  const authority = new URL(input.settings.authority_origin);
  if (target.protocol !== authenticationConfig.authority.protocol || target.origin !== authority.origin || target.username || target.password) {
    throw refusal(errors.browser_refused);
  }
  const browser = input.settings.browser[process.platform];
  if (!browser) throw refusal(errors.browser_unconfigured);
  await new Promise<void>((resolve, reject) => {
    execFile(browser.command, [...browser.arguments, target.href], { windowsHide: true, timeout: input.settings.login_timeout_ms }, (error) => {
      if (error) reject(refusal(errors.browser_unavailable));
      else resolve();
    });
  });
}
