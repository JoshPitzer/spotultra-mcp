Needed only when status lists `sign_in` as pending.

Setup needs the Azure CLI for either sign-in option: it reads the tenant ID and checks the user's rights. Spotultra itself never runs the Azure CLI and never reuses its session. On Windows, `az` runs through `az.cmd`; follow `setup/windows` for every Azure CLI command.

1. Check whether it is installed **[O]**:

   ```sh
   az version -o json
   ```

   Its `azure-cli` field is the version.

2. If the command is not found, explain: **“Setup uses Microsoft’s Azure CLI to identify your organization and check the connection settings. It’s missing on this computer. May I install it so I can continue?”** Show the proposed supported installation method and apply only the approved prerequisite change. Do not ask again when that exact change is already authorized. Offer the [manual installation instructions](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) if the person prefers to install it themselves or the assistant cannot complete the installation through supported tools.
3. If the user chooses you, name the command first and then run it **[N]**: on macOS `brew install azure-cli` (this needs Homebrew; if Homebrew is missing, say so and fall back to the user installing), on Windows `winget install --exact --id Microsoft.AzureCLI`.
4. Run the version check again and continue only when it prints a version.

Next: `setup/tenant`.
