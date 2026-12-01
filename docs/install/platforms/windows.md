# SpotUltra platform guide for native Windows

Use this guide only for native Windows after the landing guide establishes an installation task, required approvals, client selection and release. Read the selected client guide before changing the machine. For review-only requests, review these instructions without executing them. WSL is a different target and is not covered by this native Windows procedure.

The landing guide owns shared decisions and passes the selected release metadata, approved components, account/tenant choices and selected client into this procedure. This guide owns Windows commands and path resolution; the client guide owns execution modes, MCP registration and permissions. Run each stage at the corresponding point in the landing workflow.

## 1 Establish the real Windows user context

Perform prerequisite discovery, npm/pipx installation, MCP setup/status/authentication/CLI registration and settings changes in the real normal user's environment. Do not run the whole installation as Administrator.

Inspect `$env:LOCALAPPDATA`, `$env:APPDATA`, `$env:USERPROFILE` and relevant `SPOTULTRA_*`, `PIPX_HOME`, `PIPX_BIN_DIR` and `CODEX_HOME` overrides without printing credentials. A `LOCALAPPDATA` containing `#!sandbox.` is redirected and must not determine the installation's state or pipx location. Follow the selected client's supported execution mechanism to obtain the correct user context. Do not blindly overwrite environment variables or infer the user's home from a sandbox workspace.

Inspect the installed package's `config/runtime.json` when available. This MCP build defaults to `%LOCALAPPDATA%\Spotultra`, unless `--home` or `SPOTULTRA_HOME` selects another state home. Record the actual state home, profile, chosen data root and effective pipx home. Ensure MCP setup and its registered server use the same intended context. If default launcher inheritance does not preserve that context, use only supported explicit state/profile settings after approval. Verify the resulting registered server; a successful command in a redirected environment is not a successful normal-user installation.

## 2 Discover prerequisites

Read Node.js/npm requirements from the selected release. Inspect Node.js, `npm.cmd`, Git, Azure CLI and the selected assistant/client locally after the landing guide's check approval. Show actual versions in the landing guide's prerequisite table. Install missing approved prerequisites from official distributions or the user's existing supported package manager. WinGet is optional. Reopen a normal-user shell after PATH changes and repeat discovery.

For an accepted CLI installation, resolve one Python interpreter meeting the release's pipx requirement. In the shell running these examples, set `$release` to the parsed JSON from the exact pinned manifest URL supplied by the landing guide; do not assume it persists between tool calls. Do not require `py.exe`: it may be absent while Python is installed.

```powershell
$requiredPython = [string]$release.requirements.pipx_python
if ($requiredPython -notmatch '^>=\d+\.\d+$') { throw 'Unsupported Python requirement format in the selected release.' }
$minimumPython = $requiredPython.Substring(2)
$minimumVersion = [Version]$minimumPython
$candidates = @()
foreach ($launcher in @(Get-Command py.exe -All -CommandType Application -ErrorAction SilentlyContinue)) {
    try {
        $resolved = @(& $launcher.Source -3 -c 'import sys; print(sys.executable)' 2>$null)
        if ($LASTEXITCODE -eq 0 -and $resolved.Count -eq 1) {
            $candidates += [string]$resolved[0]
        }
    } catch { continue }
}
$candidates += @(Get-Command python.exe -All -CommandType Application -ErrorAction SilentlyContinue |
    ForEach-Object { $_.Source })
$setupPython = $null
foreach ($candidate in @($candidates | Select-Object -Unique)) {
    # Avoid starting a Store alias while probing installed interpreters.
    if ($candidate -match '[\\/]Microsoft[\\/]WindowsApps[\\/]') { continue }
    if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { continue }
    try {
        $probe = @(& $candidate -c 'import sys,json; print(json.dumps(dict(executable=sys.executable, major=sys.version_info.major, minor=sys.version_info.minor)))' 2>$null)
        if ($LASTEXITCODE -ne 0 -or $probe.Count -ne 1) { continue }
        $pythonInfo = $probe[0] | ConvertFrom-Json -ErrorAction Stop
        $foundVersion = [Version]::new([int]$pythonInfo.major, [int]$pythonInfo.minor)
        if ($foundVersion -lt $minimumVersion) { continue }
        if (!(Test-Path -LiteralPath $pythonInfo.executable -PathType Leaf)) { continue }
        $setupPython = [string]$pythonInfo.executable
        break
    } catch { continue }
}
if (!$setupPython) {
    throw 'No compatible installed Python was resolved. Inspect other installed versions or obtain approval to install Python.'
}
& $setupPython -c 'import sys; print(sys.version); print(sys.executable)'
if ($LASTEXITCODE -ne 0) { throw 'The selected Python interpreter could not start.' }
& $setupPython -m pipx --version
```

This selection validates candidates rather than invoking an array of `.Source` values or stopping at an unsupported first match. If no candidate is suitable, inspect other installed versions (including the launcher's supported listing when available) before proposing installation. Apply scalar selection and version validation to Node, Git and other discovered executables too. Use `$setupPython` consistently for pipx commands. Install missing pipx only after approval:

```powershell
& $setupPython -m pip install --user pipx
if ($LASTEXITCODE -ne 0) { throw 'pipx installation failed.' }
& $setupPython -m pipx ensurepath
```

Re-resolve variables in a new shell; do not assume shell variables persist between assistant tool calls. Check that a Python app-execution alias actually starts Python rather than opening the Store.

Record pipx availability, `PIPX_HOME`, `PIPX_BIN_DIR`, and current-process PATH membership as separate preflight results. Existing pipx can be installed correctly while its application directory is absent from PATH:

```powershell
$pipxHome = (& $setupPython -m pipx environment --value PIPX_HOME).Trim()
if ($LASTEXITCODE -ne 0 -or !$pipxHome) { throw 'Could not resolve pipx home.' }
$pipxBin = (& $setupPython -m pipx environment --value PIPX_BIN_DIR).Trim()
if ($LASTEXITCODE -ne 0 -or !$pipxBin) { throw 'Could not resolve pipx application directory.' }
$normalizedBin = $pipxBin.TrimEnd('\', '/')
$pipxBinOnPath = @($env:PATH -split ';' | Where-Object {
    $_.Trim().Trim('"').TrimEnd('\', '/') -ieq $normalizedBin
}).Count -gt 0
[PSCustomObject]@{ PipxHome = $pipxHome; ApplicationDirectory = $pipxBin; OnCurrentPath = $pipxBinOnPath }
```

When PATH is missing the application directory, explain the change and retain existing authorization or ask before updating it with `& $setupPython -m pipx ensurepath`; check its exit code. A user PATH update does not refresh existing shells or the desktop app. Continue verification through the exact installed executable. Report separately whether bare `spotultra` resolves to this installation; check again in a fresh shell when necessary. Never overwrite the whole PATH to fix this.

Official sources: [Node.js](https://nodejs.org/en/download/), [Python](https://www.python.org/downloads/windows/), [Git](https://git-scm.com/install/windows), [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli-windows), [pipx](https://pipx.pypa.io/stable/how-to/install-pipx.html).

## 3 Download approved artifacts

Use the selected release's metadata, not independently copied versions/hashes. The landing guide owns download-account selection and permission. Before private downloads verify that the Azure session's identity matches that selection and its tenant matches the release's artifact-storage tenant. This is separate from the user's Fabric/Power BI tenant. Ask before changing context; do not silently change subscriptions, clear sessions or substitute an identity.

If sign-in is required, launch the selected storage tenant's interactive sign-in in the user's regular external browser. When Windows broker/subscription-selection behavior prevents that flow, use process-local overrides and restore them immediately:

```powershell
# $storageTenant comes from the selected release, not the user's Fabric tenant.
$previousSelector = [Environment]::GetEnvironmentVariable('AZURE_CORE_LOGIN_EXPERIENCE_V2', 'Process')
$previousBroker = [Environment]::GetEnvironmentVariable('AZURE_CORE_ENABLE_BROKER_ON_WINDOWS', 'Process')
try {
    $env:AZURE_CORE_LOGIN_EXPERIENCE_V2 = 'off'
    $env:AZURE_CORE_ENABLE_BROKER_ON_WINDOWS = 'false'
    az login --tenant $storageTenant --allow-no-subscriptions --output none
    if ($LASTEXITCODE -ne 0) { throw 'Sign-in to the selected storage tenant failed.' }
} finally {
    [Environment]::SetEnvironmentVariable('AZURE_CORE_LOGIN_EXPERIENCE_V2', $previousSelector, 'Process')
    [Environment]::SetEnvironmentVariable('AZURE_CORE_ENABLE_BROKER_ON_WINDOWS', $previousBroker, 'Process')
}
```

The landing guide supplies the parsed manifest as `$release`; resolve its actual JSON in the assistant before running these examples. Create a temporary package directory; it is not the chosen data-storage directory. Download MCP only at this stage:

```powershell
$packageFolder = Join-Path ([System.IO.Path]::GetTempPath()) ('SpotUltraInstall-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $packageFolder -ErrorAction Stop
$mcpPackage = @($release.packages | Where-Object { $_.component -eq 'mcp' })[0]
if (!$mcpPackage) { throw 'MCP artifact is missing from the selected release.' }
$mcpArchive = Join-Path $packageFolder $mcpPackage.filename
az storage blob download --account-name $mcpPackage.azure.account --container-name $mcpPackage.azure.container --name $mcpPackage.azure.blob --auth-mode login --file $mcpArchive --only-show-errors --output none
if ($LASTEXITCODE -ne 0) { throw 'MCP download failed.' }
if ((Get-FileHash -LiteralPath $mcpArchive -Algorithm SHA256).Hash -ine $mcpPackage.sha256) {
    throw 'MCP checksum mismatch; do not install.'
}
```

If verified local files were supplied instead, use their resolved paths and check the same manifest hashes. Do not request an Azure download identity when no private download is needed.

### Windows Azure CLI argument handling

Run approved app inspection through `az.cmd` with simple arguments, capture JSON, and calculate counts in PowerShell rather than constructing a complex JMESPath expression containing parentheses. Resolve `$chosenAppId` from the user's approved existing-app choice first:

```powershell
$appJson = @(az.cmd ad app show --id $chosenAppId --output json --only-show-errors)
if ($LASTEXITCODE -ne 0) { throw 'App inspection failed; inspect the actual error before changing identity or permissions.' }
$app = ($appJson -join "`n") | ConvertFrom-Json -ErrorAction Stop
[PSCustomObject]@{
    AppId = $app.appId
    SecretCount = @($app.passwordCredentials).Count
    CertificateCount = @($app.keyCredentials).Count
}
```

Keep the captured app object local; print only the needed non-secret summary. A `was unexpected at this time` error from the command shim is a shell parsing failure. Correct argument handling before retrying; changing tenant consent or credentials does not fix it. Windows argument handling must be exercised through the actual `az.cmd` shim before claiming native validation.

## 4 Install and configure MCP

After installation approval, inspect existing installations before replacement and install the verified archive:

```powershell
npm.cmd install --global --ignore-scripts=false --allow-scripts=@azure/msal-node-extensions,keytar $mcpArchive
if ($LASTEXITCODE -ne 0) { throw 'MCP installation failed.' }
$npmRoot = (npm.cmd root --global).Trim()
if ($LASTEXITCODE -ne 0 -or !$npmRoot) { throw 'Could not locate the npm package root.' }
node (Join-Path $npmRoot 'spotultra-mcp/verify-auth.mjs')
if ($LASTEXITCODE -ne 0) { throw 'MCP authentication dependencies failed to load; stop before sign-in.' }
$npmPrefix = (npm.cmd prefix --global).Trim()
if ($LASTEXITCODE -ne 0) { throw 'Could not locate the npm prefix.' }
$mcpProgram = Join-Path $npmPrefix 'spotultra-mcp.cmd'
& $mcpProgram --help
if ($LASTEXITCODE -ne 0) { throw 'The installed MCP command did not start.' }
& $mcpProgram status
& $mcpProgram onboarding
```

Keep the required native authentication dependency scripts enabled during installations and upgrades. The scoped npm 11.19 allowlist above permits `@azure/msal-node-extensions` and `keytar`; do not use `--ignore-scripts`. Require `verify-auth.mjs` to exit successfully before sign-in, including when the selected version is already installed. A help/status check alone does not verify that the protected authentication dependencies can load. If verification fails, stop and report the installation error; repair the approved package installation with its required scripts enabled, then repeat the check.

The landing guide asks the user where to store data. Resolve their selected parent and pass it to `setup --data-home`. MCP creates `spotultra-data` inside it. Record the exact status `data.data_root`; never infer it from a download folder or another machine. Preserve the selected state/profile options for all later commands.

Use the landing guide's corpus and sign-in stages and the installed onboarding's product-specific instructions. For a Microsoft tenant-scoped Azure login needed by onboarding, reuse the process-local browser procedure with the user's explicitly chosen Fabric/Power BI tenant, not the storage tenant. Register MCP through the selected client guide using the exact server metadata from normal-user status.

## 5 Install and configure the optional CLI

After MCP is operational and the CLI and any missing prerequisites are approved, inspect existing pipx installations. If a private download is required, reverify the selected storage identity/context after onboarding; do not use a different current tenant silently.

```powershell
& $setupPython -m pipx list --json
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect pipx installations.' }
$cliPackage = @($release.packages | Where-Object { $_.component -eq 'cli' })[0]
if (!$cliPackage) { throw 'CLI artifact is missing from the selected release.' }
$cliWheel = Join-Path $packageFolder $cliPackage.filename
az storage blob download --account-name $cliPackage.azure.account --container-name $cliPackage.azure.container --name $cliPackage.azure.blob --auth-mode login --file $cliWheel --only-show-errors --output none
if ($LASTEXITCODE -ne 0) { throw 'CLI download failed.' }
if ((Get-FileHash -LiteralPath $cliWheel -Algorithm SHA256).Hash -ine $cliPackage.sha256) {
    throw 'CLI checksum mismatch; do not install.'
}
& $setupPython -m pipx install --python $setupPython $cliWheel
if ($LASTEXITCODE -ne 0) { throw 'CLI installation failed.' }
$pipxHome = (& $setupPython -m pipx environment --value PIPX_HOME).Trim()
if ($LASTEXITCODE -ne 0 -or !$pipxHome) { throw 'Could not resolve pipx home.' }
$cliExe = Join-Path $pipxHome 'venvs\spotultra\Scripts\spotultra.exe'
$cliPython = Join-Path $pipxHome 'venvs\spotultra\Scripts\python.exe'
if (!(Test-Path -LiteralPath $cliExe) -or !(Test-Path -LiteralPath $cliPython)) {
    throw 'The installed CLI executable or interpreter is missing.'
}
& $cliExe --help
& $cliPython -c "import importlib.metadata; print(importlib.metadata.version('spotultra'))"
```

Use pipx JSON metadata if the environment has a custom name/layout. Do not silently force-replace an installation. When the user approves replacement, install the verified selected wheel even if an old build has the same version; compare source/artifact metadata where available.

Merge `mcp.data_root` into the effective CLI YAML settings using the resolved pipx Python and a YAML writer, preserving other settings and Windows path encoding. The default file is `~/.spotultra/settings.yaml`; resolve overrides in the normal user context. `SPOTULTRA_CONFIG` means a JSON profile for MCP and a YAML settings file for CLI, so do not export one application's override globally for both.

## 6 Verify and register

Apply the selected client guide's execution approval before catalog/connectivity commands. Using the exact CLI executable in that approved mode, run `catalog init` and `catalog status --json`, check both exit codes, and confirm the catalog is inside the recorded data root. Keep an MCP connection running for the landing guide's authorized read-only connectivity check. No tenant writes belong in installation verification.

After successful checks, register the exact pipx environment executable:

```powershell
& $mcpProgram cli register --cli-executable $cliExe
if ($LASTEXITCODE -ne 0) { throw 'CLI registration failed.' }
& $mcpProgram cli status
```

Use the same state/profile options as setup. Confirm registration and catalog readiness separately. Refresh an MCP connection for the capability notice. Return the actual paths, versions, execution mode and individual results to the landing workflow; do not claim deferred or blocked checks passed.

## Explain this setup to the person

The commands and technical paths in this guide are for the Setup Assistant to execute. Lead user-facing messages with the step's purpose, their actual choice and what happens next. Reuse the shared wording for prerequisites, data location, Microsoft account/organization, sign-in, CLI access and verification. Keep already-given decisions and approvals; do not repeat the CLI-installation question when the opening request included it. State concrete proposed software/settings changes before obtaining any required approval, and keep versions, identifiers and paths as supporting evidence.

When something fails, explain the unavailable capability and next recovery step in ordinary language, retaining the exact error for diagnosis. Do not make the person troubleshoot command syntax, internal directory structure or package-manager messages when the assistant can handle them. Stop at a real host refusal and identify the manual step only when it is necessary. Make no machine-specific storage or identity assumptions.

Explain a command-availability/PATH problem as: **“SpotUltra is installed, but this running app has not picked up its command location yet. I can continue the checks using the installed program's exact path.”** Use that wording only when those facts are verified. The assistant resolves Python candidates, command shims and pipx paths. Refresh or start a supported new shell/client context only when needed; explain any unavoidable user restart as loading the installed connection/settings, not as an unexplained instruction to open PowerShell and troubleshoot PATH.

When Windows sign-in protection matters, explain that Microsoft sign-in is protected for the normal Windows user. Do not describe Codex's outside-sandbox mode as Windows Administrator access or ask the person to run the whole setup as Administrator. If a particular OS action requires a separate prompt, explain that specific action and let the person review it. Never request passwords or recovery codes in chat.
