import { constants, closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import settings from "../../config/storage/uncertain-writes.json" with { type: "json" };
import { executionConfig } from "../execution/config.js";
import { OperationExecutorError } from "../execution/errors.js";
import { issueToken, ownerKey } from "../execution/tickets.js";
import { checkApproval, type UncertainWrites, type WriteAttempt } from "../execution/uncertain.js";

function database(root?: string): DatabaseSync {
  if (root === undefined) return new DatabaseSync("");
  const directory = join(root, settings.directory);
  mkdirSync(directory, { recursive: true, mode: constants.S_IRWXU });
  const path = join(directory, settings.file);
  closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, constants.S_IRUSR | constants.S_IWUSR));
  return new DatabaseSync(path);
}

function running(pid: number): boolean {
  if (pid === 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return !(error instanceof Error && "code" in error && error.code === settings.no_process); }
}

function open(root?: string) {
  const db = database(root);
  try {
    db.exec(settings.create);
    return { db, lookup: db.prepare(settings.lookup), add: db.prepare(settings.add), replace: db.prepare(settings.replace),
      retain: db.prepare(settings.retain), remove: db.prepare(settings.remove) };
  } catch (error) { db.close(); throw error; }
}

export function createUncertainWrites(root?: string): UncertainWrites {
  let index: ReturnType<typeof open> | undefined;
  let closing = false;
  let active = 0;
  function ready() {
    if (closing) throw new OperationExecutorError(executionConfig.codes.ticket_store_closed);
    return index ??= open(root);
  }
  function lookup(owner: string, key: string) {
    const row = ready().lookup.get(owner, key);
    if (!row) return undefined;
    const pid = Number(row.pid);
    const attempt: WriteAttempt = { token: String(row.attempt), active: running(pid), ...(typeof row.correlation === "string" ? { correlation: row.correlation } : {}) };
    return { pid, attempt };
  }
  function closeIdle() {
    if (closing && !active && index) { index.db.close(); index = undefined; }
  }
  return {
    get(context, key) { return lookup(ownerKey(context), key)?.attempt; },
    begin(context, key, approval) {
      const owner = ownerKey(context);
      const old = lookup(owner, key);
      checkApproval(old?.attempt, approval);
      const token = issueToken();
      const db = ready();
      const result = old ? db.replace.run(token, process.pid, owner, key, old.attempt.token, old.pid)
        : db.add.run(owner, key, token, process.pid);
      if (!result.changes) throw new OperationExecutorError(executionConfig.codes.retry_confirmation_invalid);
      active++;
      return token;
    },
    settle(context, key, token, uncertain, correlation) {
      const db = index!;
      const owner = ownerKey(context);
      try {
        if (uncertain) db.retain.run(correlation ?? null, owner, key, token);
        else db.remove.run(owner, key, token);
      } finally { active--; closeIdle(); }
    },
    resolved(context, key, token) {
      ready().remove.run(ownerKey(context), key, token);
    },
    close() { closing = true; closeIdle(); },
  };
}
