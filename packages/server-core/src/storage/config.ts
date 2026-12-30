import bindings from "../../config/storage/bindings.json" with { type: "json" };
import downloads from "../../config/storage/downloads.json" with { type: "json" };
import errors from "../../config/storage/errors.json" with { type: "json" };
import files from "../../config/storage/files.json" with { type: "json" };
import local from "../../config/storage/local.json" with { type: "json" };
import replace from "../../config/storage/replace.json" with { type: "json" };
import results from "../../config/storage/results.json" with { type: "json" };
import uncertainWrites from "../../config/storage/uncertain-writes.json" with { type: "json" };

export const storageConfig = { bindings, downloads, errors, files, local, replace, results, uncertain_writes: uncertainWrites };
