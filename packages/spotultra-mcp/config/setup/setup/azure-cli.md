Needed only when status lists `sign_in` as pending.

Setup needs the Azure CLI for either sign-in option: it reads the tenant ID and checks the user's rights. With the Azure CLI sign-in (default), SpotUltra also uses that sign-in to connect to Microsoft. With the own Entra app, SpotUltra does not use it. On Windows, `az` runs through `az.cmd`; follow `setup/windows` for every Azure CLI command.

1. Check whether it is installed **[O]**:

   ```sh
   az version -o json
   ```

   Its `azure-cli` field is the version.

2. If the command is not found, ask: **“Setup needs Microsoft’s Azure CLI to find your organization, and it isn’t installed. Install it?”** Name the installation method in a short clause of that sentence, and apply only the approved prerequisite change. Do not ask again when that exact change is already authorized. Offer the [manual installation instructions](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli) if the person prefers to install it themselves or the assistant cannot complete the installation through supported tools.
3. If the user chooses you, name the command first and then run it **[N]**: on macOS `brew install azure-cli` (this needs Homebrew; if Homebrew is missing, say so and fall back to the user installing), on Windows `winget install --exact --id Microsoft.AzureCLI`.
4. Run the version check again and continue only when it prints a version.
5. Run `az account show -o json`. If it says to run `az login`, nobody is signed in to the Azure CLI yet. Say one sentence: **“A browser window will open, so please sign in there with your Microsoft work account.”** Then run the command below and let the user finish in the browser:

   ```sh
   az login --allow-no-subscriptions
   ```

Next: `setup/tenant`.
