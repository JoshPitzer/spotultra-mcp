import artifacts from "../../config/storage/artifacts.json" with { type: "json" };
import bindings from "../../config/storage/bindings.json" with { type: "json" };
import errors from "../../config/storage/errors.json" with { type: "json" };
import files from "../../config/storage/files.json" with { type: "json" };

export const storageConfig = { artifacts, bindings, errors, files };
