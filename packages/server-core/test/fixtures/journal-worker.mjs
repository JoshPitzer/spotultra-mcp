import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { createUncertainWrites } from "../../dist/src/storage/uncertain-writes.js";
import settings from "../../config/storage/uncertain-writes.json" with { type: "json" };

const [mode, root, id] = process.argv.slice(2);
const context = { tenant_id: "fixture-tenant", account_id: "fixture-account" };

if (mode === "lock") {
  const db = new DatabaseSync(join(root, settings.directory, settings.file), { timeout: settings.busy_timeout_ms });
  db.exec(`BEGIN ${id}`);
  process.send({ ready: true });
  const [release] = await once(process, "message");
  await setTimeout(release.delay ?? 0);
  db.exec("ROLLBACK");
  db.close();
} else {
  const journal = createUncertainWrites(root);
  process.send({ ready: true });
  const [start] = await once(process, "message");
  if (mode === "stress") {
    for (let i = 0; i < start.operations; i++) {
      const key = `${id}-${i}`;
      assertAbsent(journal.get(context, key));
      const token = journal.begin(context, key);
      journal.settle(context, key, token, false);
    }
    process.send({ completed: start.operations });
  } else if (mode === "race") {
    let token;
    try { token = journal.begin(context, "same-request"); process.send({ acquired: true }); }
    catch (error) { process.send({ acquired: false, code: error.code }); }
    await once(process, "message");
    if (token) journal.settle(context, "same-request", token, false);
  }
  journal.close();
}
process.disconnect();

function assertAbsent(value) {
  if (value !== undefined) throw new Error("unexpected existing attempt");
}
