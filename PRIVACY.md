# SpotUltra MCP Privacy Policy

Last updated: December 26, 2026

This Privacy Policy explains how information is handled when you use SpotUltra MCP, including information processed on your device, sent to connected services, and made available to your AI agent.

SpotUltra MCP does not send your Microsoft account information, tenant data, queries or results to the project maintainer. The maintainer does not collect, host or manage the data processed through your installation.

## Information processed and its purposes

SpotUltra MCP processes the information needed to sign you in, connect to Microsoft services and carry out the operations you request. This can include:

- Account, tenant and application identifiers, sign-in tokens and permission information.
- Tool requests, resource identifiers, queries, operation parameters and files used as inputs.
- Service responses, downloaded files, errors and records of operation progress and results.
- Local configuration and the locations of your working files.

This information supports authentication, requested operations, presentation of results, error handling and recovery of interrupted work. Business or personal information in source data can appear in queries, responses and saved records.

## Local storage and protection

Sign-in takes place through Microsoft. Persisted user sign-in tokens use macOS Keychain or Windows user-level data protection. Account-selection information, settings, permission metadata and working files are stored separately under ordinary filesystem controls. If you configure application authentication, its secret or private-key file remains under the controls of your environment.

Your data folder contains input files, downloads and operation history, and while a request is in progress it can hold the request's large values, which may include credentials. You are responsible for who else can read the data folder. On macOS and Linux, SpotUltra MCP makes its temporary folders readable only by you. On Windows it does not change the permissions of these folders: they inherit the access of the data folder you chose. While SpotUltra MCP runs, it also keeps a local access key for the SpotUltra CLI in the data folder. On every operating system that key file is readable only by you. It is deleted when SpotUltra MCP closes normally; a file left behind by a process that ended abruptly is deleted the next time SpotUltra MCP starts. If SpotUltra MCP cannot make the file private, it does not write the key, and the SpotUltra CLI cannot use that connection. A data folder inside your user profile is private to you by default; a folder on another drive or a shared location may be readable by other users of the machine or network. Protect access to these folders and consider copies retained by synchronization, backup and version-control services. Protected token storage does not encrypt all project files or operation results.

## Information sent to connected services

Microsoft receives the sign-in information and the queries, identifiers, parameters and file contents needed for the operations you invoke. SpotUltra MCP sends relevant requests to Microsoft APIs and hosted MCP servers and returns their results to your AI client. Microsoft features invoked through those services are governed by Microsoft's terms and your organization's arrangements.

Package installation and updates contact npm or PyPI as applicable. Downloads and update checks of the operations reference contact npm, or the npm registry your computer is configured to use. Those providers handle their own access information under their policies.

## AI agents and their providers

Your AI agent and its provider may receive and retain prompts, conversation history, tool requests and results, resource information, query output, file contents, images and diagnostics made available during your work. What is shared depends on the agent's permissions, the features you use, your account settings and your organization's agreement. Running SpotUltra locally does not determine where your AI provider processes or stores that information.

Review the terms, privacy policy, data-use and training settings, and retention controls that apply to your chosen AI product. Provider references include [OpenAI's terms and privacy policies](https://openai.com/policies/) and [Anthropic's terms and privacy policies](https://www.anthropic.com/legal).

For enterprise requirements, evaluate **Zero Data Retention (ZDR)** or equivalent enterprise retention controls with your AI provider. Confirm eligibility and coverage for the specific agent, account, authentication method and features your organization uses. An arrangement for an underlying API does not automatically cover every agent product. See [OpenAI's API data controls](https://developers.openai.com/api/docs/guides/your-data) and [Claude Code's ZDR documentation](https://code.claude.com/docs/en/zero-data-retention).

Your AI provider controls its retention arrangements. SpotUltra does not enable or guarantee ZDR, and provider ZDR does not erase your local files or data retained by Microsoft or other services.

## Retention and your choices

Finished API-operation records expire after 30 days by default. You can configure a different retention period, including unlimited retention. Cleanup takes place when the server starts or accesses its run storage, so expiry does not guarantee deletion while it is stopped.

Unfinished work, settings, downloaded files and records used to prevent duplicate writes do not all share that expiry. Saved files remain until removed or replaced through the relevant workflow. Deleting an operation record does not automatically delete separately downloaded results.

You control your local installation and stored files. The status command identifies their locations. Signing out removes the selected account's cached sign-in and selection records; it does not erase working data or revoke Microsoft consent. Uninstalling the package also leaves separately stored data in place. Use Microsoft's account and application controls to revoke service access, and manage local files and provider-held copies separately.

## Repository activity

Information you choose to publish in GitHub issues, pull requests or other public contributions is visible to others. Do not include credentials or private customer data. GitHub handles repository activity under its [privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).
