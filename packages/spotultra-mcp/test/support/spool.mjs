import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { temporary } from "../corpus-fixture.mjs";

export async function spoolLocation(t, prefix) {
  const data = join(await temporary(t, prefix), "spotultra-data");
  await mkdir(data);
  return join(data, "spool", String(process.pid));
}
