import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { everySection, oneSection } from "./setup-guidance.mjs";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));

const rules = [
  ["setup", /`setup\/windows` right after it/u],
  ["setup/rules", /`set_session_title`/u],
  ["setup/rules", /`\/rename SpotUltra Setup Assistant`/u],
  ["setup/rules", /required setup step, not a cosmetic one/u],
  ["setup/windows", /outside every OneDrive or other sync folder/u],
  ["setup/windows", /`az` is `az\.cmd`/u],
  ["setup/windows", /Keep `%NAME%`-shaped text out of `az` arguments/u],
  ["setup/windows", /`verify-auth\.mjs`/u],
  ["setup/windows", /`\.ps1` shim turns an unquoted comma list/u],
  ["setup/windows", /`Set-Content -Encoding utf8 <path>`/u],
  ["setup/windows", /DPAPI/u],
  ["setup/data-folder", /On Windows ask: \*\*“SpotUltra needs a local folder outside OneDrive for its files/u],
  ["setup/data-folder", /\$env:OneDriveCommercial/u],
  ["setup/data-folder", /`UserFolder` value under `HKCU:\\Software\\Microsoft\\OneDrive\\Accounts\\\*`/u],
  ["setup/data-folder", /`install\.state_home`/u],
  ["setup/data-folder", /`data_root_path_too_long` warning when the path of `spotultra-data` is long enough that SpotUltra's deepest working files would pass Windows' 260-character path limit and long paths are not enabled/u],
  ["setup/data-folder", /choose a shorter folder, such as `C:\\SpotUltra`, with the command the message gives; or enable Windows long paths, which needs administrator rights, and then continue with the folder in use/u],
  ["setup/data-folder", /If the user asks whether long paths are enabled on their computer, offer to check; with their agreement run `[^`]+ status` and report `data\.windows_long_paths`/u],
  ["setup/azure-cli", /`az\.cmd`/u],
  ["setup/tenant", /`tenantDefaultDomain` is `null`[^\n]*before asking the user anything/u],
  ["setup/tenant", /AZURE_CORE_ENABLE_BROKER_ON_WINDOWS=false/u],
  ["setup/tenant", /encrypted for the current user on Windows/u],
  ["setup/sign-in-option", /DPAPI for the current user on Windows/u],
  ["setup/entra-app/check-rights", /was unexpected at this time/u],
  ["setup/entra-app/check-rights", /whether an app exists is unknown, not none/u],
  ["setup/entra-app/create", /```powershell\n\s*if \(\(az account show --query tenantId -o tsv\) -eq '<TENANT_ID>'\) \{ az ad app create /u],
  ["setup/sign-in", /verify-auth\.mjs"`[^\n]*stop before sign-in/u],
  ["setup/register-client/claude-code", /`%USERPROFILE%\\\.claude\.json` on Windows/u],
  ["setup/register-client/claude-code", /Copy the file to a backup beside it first/u],
  ["setup/register-client/claude-code", /If it does not exist, create it with only the `mcpServers` entry below; the installation request covers this/u],
  ["setup/register-client", / selftest`\. It starts the `server` entry[^\n]*Expect `state` `pass`[^\n]*Its `registration` is the entry to register[^\n]*`args` already carries `--home`, `--config` or `--data-home`/u],
  ["setup/register-client/claude-code", /values under `registration` in `[^`]+ selftest`/u],
  ["setup/register-client/other-clients", /values under `registration` in `[^`]+ selftest`/u],
  ["setup/cli", /`PIPX_HOME` and `PIPX_BIN_DIR`[^\n]*OneDrive/u],
  ["setup/cli", /& "<CLI executable>" doctor --json/u],
  ["setup/verify", /in PowerShell, put `& ` before a quoted program path/u],
];

test("each setup section printed alone carries the Windows rule for its own step", async () => {
  for (const [name, rule] of rules) assert.match(await oneSection(cli, name), rule, name);
});

test("every Azure CLI command passes through az.cmd and no section names a package runner", async () => {
  const whole = await everySection(cli);
  const queries = [...whole.matchAll(/--query (?:"([^"]*)"|'([^']*)'|(\S+))/gu)].map((match) => match[1] ?? match[2] ?? match[3]);
  assert.ok(queries.length > 0);
  for (const query of queries) assert.ok(!/[()|&<>^]/u.test(query) || /\s/u.test(query), query);
  const commands = whole.split("\n").filter((line) => /^\s*(?:test .*&& )?az /u.test(line));
  assert.ok(commands.length > 0);
  for (const command of commands) assert.doesNotMatch(command, /'"|%[^%\s]+%/u, command);
  assert.doesNotMatch(whole, /\bnpx\b/u);
});
