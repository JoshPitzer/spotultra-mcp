import { localSystem } from "../../dist/data/system.js";

export async function onSystem(system, run) {
  const original = { ...localSystem };
  Object.assign(localSystem, system);
  try { return await run(); }
  finally { Object.assign(localSystem, original); }
}
