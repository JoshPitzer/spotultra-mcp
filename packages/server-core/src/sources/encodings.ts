import { KEYS } from "./shape.js";
import { isLoaded, type Encoded, type ValueSourceLayer } from "./types.js";

export function conditionalEncodings(layer: ValueSourceLayer, id: string): readonly (Encoded & { readonly member: string })[] | undefined {
  const loaded = layer.operation(id);
  return isLoaded(loaded) ? loaded.document[KEYS.members].flatMap((member) => {
    const encoded = member[KEYS.encoded];
    return encoded === undefined ? [] : [{ member: member[KEYS.member], as: encoded[KEYS.as], when: { member: encoded[KEYS.when][KEYS.member], values: encoded[KEYS.when][KEYS.values] } }];
  }) : undefined;
}
