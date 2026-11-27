import bindings from "../../config/storage/bindings.json" with { type: "json" };
import downloads from "../../config/storage/downloads.json" with { type: "json" };
import errors from "../../config/storage/errors.json" with { type: "json" };
import files from "../../config/storage/files.json" with { type: "json" };
import local from "../../config/storage/local.json" with { type: "json" };
import replace from "../../config/storage/replace.json" with { type: "json" };
import spool from "../../config/storage/spool.json" with { type: "json" };

export const storageConfig = { bindings, downloads, errors, files, local, replace, spool };
