import permissions from "../../config/catalog/permissions.json" with { type: "json" };
import deprecated from "../../config/catalog/deprecated.json" with { type: "json" };
import derivation from "../../config/catalog/derivation.json" with { type: "json" };
import effects from "../../config/catalog/effects.json" with { type: "json" };
import errors from "../../config/catalog/errors.json" with { type: "json" };
import indexes from "../../config/catalog/indexes.json" with { type: "json" };
import limits from "../../config/catalog/limits.json" with { type: "json" };
import marker from "../../config/catalog/marker.json" with { type: "json" };
import markdown from "../../config/catalog/markdown.json" with { type: "json" };
import replies from "../../config/catalog/replies.json" with { type: "json" };
import retired from "../../config/catalog/retired.json" with { type: "json" };
import search from "../../config/catalog/search.json" with { type: "json" };

const { keys, reasons, ...common } = marker;

function markerSettings<Own extends { readonly keys: object; readonly errors: { readonly reasons: object } }>(own: Own) {
  return { ...common, ...own, keys: { ...keys, ...own.keys }, errors: { ...own.errors, reasons: { ...reasons, ...own.errors.reasons } } };
}

export const catalogConfig = { permissions, deprecated: markerSettings(deprecated), derivation, effects, errors, indexes, limits, markdown, replies, retired: markerSettings(retired), search };
