import { constants, closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { executionConfig } from "../execution/config.js";
import { OperationExecutorError } from "../execution/errors.js";
import { issueToken, ownerKey } from "../execution/tickets.js";
import { checkApproval, type UncertainWrites, type WriteAttempt } from "../execution/uncertain.js";
import { storageConfig } from "./config.js";

const settings = storageConfig.uncertain_writes;

type JournalOperation = "initialize" | "lookup" | "begin" | "settle" | "resolve";

function guarded<T>(operation: JournalOperation, work: () => T): T {
  try { return work(); }
  catch (error) {
    if (error instanceof OperationExecutorError) throw error;
    const sqlite = error instanceof Error && "errcode" in error && typeof error.errcode === "number" ? error.errcode : undefined;
    const primary = sqlite === undefined ? undefined : sqlite & settings.sqlite_primary_mask;
    const native = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
    let code = executionConfig.codes.write_journal_failed;
    let message = settings.messages.failed;
    if (primary !== undefined && settings.busy_codes.includes(primary)) {
      code = executionConfig.codes.write_journal_busy;
      message = settings.messages.busy;
    } else if ((primary !== undefined && settings.access_codes.includes(primary)) || (native !== undefined && settings.access_errors.includes(native))) {
      code = executionConfig.codes.write_journal_access;
      message = settings.messages.access;
    } else if (primary !== undefined && settings.corrupt_codes.includes(primary)) {
      code = executionConfig.codes.write_journal_corrupt;
      message = settings.messages.corrupt;
    } else if (primary !== undefined && settings.io_codes.includes(primary)) {
      code = executionConfig.codes.write_journal_io;
      message = settings.messages.io;
    }
    throw new OperationExecutorError(code, {
      message, storage_operation: operation,
      ...(sqlite === undefined ? {} : { sqlite_code: sqlite }),
      ...(code === executionConfig.codes.write_journal_busy ? { retry_after_ms: settings.retry_after_ms } : {}),
    });
  }
}

function database(root?: string): DatabaseSync {
  if (root === undefined) return new DatabaseSync("", { timeout: settings.busy_timeout_ms });
  const directory = join(root, settings.directory);
  mkdirSync(directory, { recursive: true, mode: constants.S_IRWXU });
  const path = join(directory, settings.file);
  closeSync(openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, constants.S_IRUSR | constants.S_IWUSR));
  return new DatabaseSync(path, { timeout: settings.busy_timeout_ms });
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
    return index ??= guarded("initialize", () => open(root));
  }
  function lookup(owner: string, key: string) {
    const row = guarded("lookup", () => ready().lookup.get(owner, key));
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
      const result = guarded("begin", () => old ? db.replace.run(token, process.pid, owner, key, old.attempt.token, old.pid)
        : db.add.run(owner, key, token, process.pid));
      if (!result.changes) throw new OperationExecutorError(executionConfig.codes.retry_confirmation_invalid);
      active++;
      return token;
    },
    settle(context, key, token, uncertain, correlation) {
      const db = index!;
      const owner = ownerKey(context);
      try {
        guarded("settle", () => {
          if (uncertain) db.retain.run(correlation ?? null, owner, key, token);
          else db.remove.run(owner, key, token);
        });
      } finally { active--; closeIdle(); }
    },
    resolved(context, key, token) {
      guarded("resolve", () => ready().remove.run(ownerKey(context), key, token));
    },
    close() { closing = true; closeIdle(); },
  };
}
