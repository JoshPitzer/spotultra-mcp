import corpus from "../../config/data/corpus.json" with { type: "json" };
import errors from "../../config/data/errors.json" with { type: "json" };
import git from "../../config/data/git.json" with { type: "json" };
import setup from "../../config/data/setup.json" with { type: "json" };
import status from "../../config/data/status.json" with { type: "json" };

export const dataConfig = { corpus, errors, git, setup, status };
