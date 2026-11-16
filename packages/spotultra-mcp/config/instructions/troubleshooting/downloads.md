An operation on `spotultra/api-operations` saves the body of its answer in a `downloads` folder inside the user's `spotultra-data` folder, so that folder must exist. That is true of a file the operation returns and equally of a JSON, XML or text answer; a paged read saves each page as its own file. The result's `download` gives the path.

`spotultra_status` shows `data_state` and, when ready, the `downloads` folder. When the folder is not ready, its `to_do` gives the command that fixes it; ask the user where the folder should live, run that command, and have the MCP client restarted.

The saved files contain tenant data and stay in the folder until the user removes them. Always tell the user the path of a file they asked for, and tell them that answers are kept there when they ask what the MCP stores.
