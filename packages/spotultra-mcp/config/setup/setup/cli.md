Optional. The Spotultra CLI is a separate program for developing semantic models and reports locally. It needs Spotultra MCP and uses it for everything in the tenant; Spotultra MCP works without it.

**Ask** the user one question: "Do you want the Spotultra CLI, to develop semantic models and reports on this machine? It is optional." Nothing is installed without a yes. If the user says no, nothing else in setup changes, and the CLI can be added later.

On a yes:

1. **Ask** the user where the Spotultra CLI's folder is on this machine: the folder of its source, which holds `pyproject.toml`. The CLI is not published, so there is nothing to download. Check that the folder holds `pyproject.toml`; if it does not, say so and ask again.
2. Install it in that folder. If the folder has no `.venv` folder, create a virtual environment there with `python3 -m venv .venv`. Then run `.venv/bin/pip install -e .` in the folder. The program is `<CLI folder>/.venv/bin/spotultra`; use that path for every CLI command.
3. Run `{program} status` and read `data.data_root`. Run `{program} setup --data-home <data.data_root>` with that value exactly. It creates the `catalog` folder in `spotultra-data` and changes nothing else that is already there.
4. Write the CLI's settings file, `settings.yaml` in the folder `~/.spotultra/` (or in the folder `SPOTULTRA_AUTH_HOME` names, when that variable is set for the CLI). Create the folder if it is missing. The file holds the data folder's location:

   ```yaml
   mcp:
     data_root: <data.data_root>
   ```

   If the file already exists, keep the rest of it and set only `mcp.data_root`.
5. Run `<CLI folder>/.venv/bin/spotultra catalog init`. It writes the catalog's scaffolding inside the `catalog` folder.
6. On the selected installation, register the exact local executable with `{program} cli register --cli-executable "<absolute path>"`, using the same MCP profile and state options. Use an executable inside the selected environment when pipx exposes several copies. `{program} cli status` reports the registration and catalog separately. Tell the user which CLI was registered and where its catalog is. A new MCP connection picks up CLI discovery at the setup handoff.

**Adding it later, to an installation that already works.** Do the same steps, when the user asks for the CLI. The rest of setup is not repeated: the MCP stays operational throughout, and a fresh MCP-enabled session receives the registered CLI notice.

Next: `setup/finish`.
