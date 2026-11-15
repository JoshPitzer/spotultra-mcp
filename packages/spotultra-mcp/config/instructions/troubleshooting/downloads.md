An operation on `spotultra/api-operations` that returns a file saves it in a `downloads` folder inside the user's `spotultra-data` folder, so that folder must exist.

`spotultra_status` shows `data_state` and, when ready, the `downloads` folder. When the folder is not ready, its `to_do` gives the command that fixes it; ask the user where the folder should live, run that command, and have the MCP client restarted.

Downloaded files contain tenant data and stay in the folder until the user removes them. Always tell the user the path of a file you downloaded.
