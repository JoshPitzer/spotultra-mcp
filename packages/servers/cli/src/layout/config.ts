import layout from "../../config/layout/layout.json" with { type: "json" };
import { exchange } from "../shared/config.js";

export const layoutConfig = {
  ...layout,
  ...exchange.layout,
  item: { ...layout.item, ...exchange.layout.item },
  payload_parts: { ...layout.payload_parts, ...exchange.layout.payload_parts },
};
