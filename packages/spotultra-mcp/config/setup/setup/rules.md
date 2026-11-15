These rules apply to every setup part.

- **Ask, do not assume.** Each step marked **Ask** needs the user's answer in the conversation before you continue. An approval for one step does not cover a later one.
- **Check, do not ask, what a command can establish.** Whether the Azure CLI is installed, which tenant it is signed in to and whether the user may register an app are found by running commands, not by asking the user.
- **Never handle credentials.** Do not ask for a password or a code. Sign-in happens in the user's browser. Never print, log or store a token.
- **Never grant consent.** Do not run `az ad app permission grant` or `az ad app permission admin-consent`, even though `az ad app permission add` suggests them. Consent is given by the user at first sign-in or by a tenant administrator.
- **Create nothing extra.** No client secret, certificate, service principal or second app.
- **Stop at a refusal.** If your own permission system or a tenant policy refuses a step, do not work around it. Tell the user what was refused and what they can do.
- **Keep Azure CLI output to identifiers and settings.** Use `--query` so its output does not carry more personal data than the step needs.

Evidence labels on Azure CLI commands:

- **[O]** the command was observed working on macOS in November 2026.
- **[N]** the command has not been run for this workflow. Check its output before relying on it and do not guess when it differs.
