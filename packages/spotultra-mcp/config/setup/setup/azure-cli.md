Needed only when status lists `sign_in` as pending.

Setup needs the Azure CLI for either sign-in option: it reads the tenant ID and checks the user's rights. Spotultra itself never runs the Azure CLI and never reuses its session.

1. Check whether it is installed **[O]**:

   ```sh
   az version --query '"azure-cli"' -o tsv
   ```

2. If the command is not found, tell the user the Azure CLI is required and **ask** which they prefer:
   - they install it themselves, following [Install the Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli), and say when it is done; or
   - you install it for them.
3. If the user chooses you, name the command first and then run it **[N]**: on macOS `brew install azure-cli` (this needs Homebrew; if Homebrew is missing, say so and fall back to the user installing), on Windows `winget install --exact --id Microsoft.AzureCLI`.
4. Run the version check again and continue only when it prints a version.

Next: `setup/tenant`.
