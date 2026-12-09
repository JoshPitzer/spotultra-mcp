import { routingConfig } from "./config.js";

const { pointer } = routingConfig.tools.argument_diagnostics;

export function escapePointerSegment(name: string): string {
  return pointer.escapes.reduce((text, [from, to]) => text.replaceAll(from!, to!), name);
}
