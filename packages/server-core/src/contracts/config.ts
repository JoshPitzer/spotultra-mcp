import sharedBounds from "../../config/contracts/bounds.json" with { type: "json" };
import grammar from "../../config/contracts/grammar.json" with { type: "json" };
import keys from "../../config/contracts/keys.json" with { type: "json" };

const bounds = { ...sharedBounds };

export const contractsConfig = { bounds, grammar, keys };
