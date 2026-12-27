import addresses from "../../config/sources/addresses.json" with { type: "json" };
import definitions from "../../config/sources/definitions.json" with { type: "json" };
import errors from "../../config/sources/errors.json" with { type: "json" };
import keys from "../../config/sources/keys.json" with { type: "json" };
import layout from "../../config/sources/layout.json" with { type: "json" };
import shape from "../../config/sources/shape.json" with { type: "json" };
import statuses from "../../config/sources/statuses.json" with { type: "json" };

export const sourcesConfig = { addresses, definitions, errors, keys, layout, shape, statuses };

export const KEYS = sourcesConfig.keys as { readonly [K in keyof typeof sourcesConfig.keys]: K };
