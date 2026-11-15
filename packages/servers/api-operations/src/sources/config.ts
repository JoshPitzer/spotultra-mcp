import addresses from "../../config/sources/addresses.json" with { type: "json" };
import errors from "../../config/sources/errors.json" with { type: "json" };
import layout from "../../config/sources/layout.json" with { type: "json" };
import shape from "../../config/sources/shape.json" with { type: "json" };

export const sourcesConfig = { addresses, errors, layout, shape };
