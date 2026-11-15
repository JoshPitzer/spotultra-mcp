import derivation from "../../config/catalog/derivation.json" with { type: "json" };
import errors from "../../config/catalog/errors.json" with { type: "json" };
import limits from "../../config/catalog/limits.json" with { type: "json" };
import markdown from "../../config/catalog/markdown.json" with { type: "json" };
import retired from "../../config/catalog/retired.json" with { type: "json" };
import search from "../../config/catalog/search.json" with { type: "json" };

export const catalogConfig = { derivation, errors, limits, markdown, retired, search };
