import permissions from "../../config/catalog/permissions.json" with { type: "json" };
import deprecated from "../../config/catalog/deprecated.json" with { type: "json" };
import derivation from "../../config/catalog/derivation.json" with { type: "json" };
import effects from "../../config/catalog/effects.json" with { type: "json" };
import errors from "../../config/catalog/errors.json" with { type: "json" };
import indexes from "../../config/catalog/indexes.json" with { type: "json" };
import limits from "../../config/catalog/limits.json" with { type: "json" };
import markdown from "../../config/catalog/markdown.json" with { type: "json" };
import replies from "../../config/catalog/replies.json" with { type: "json" };
import retired from "../../config/catalog/retired.json" with { type: "json" };
import search from "../../config/catalog/search.json" with { type: "json" };

export const catalogConfig = { permissions, deprecated, derivation, effects, errors, indexes, limits, markdown, replies, retired, search };
