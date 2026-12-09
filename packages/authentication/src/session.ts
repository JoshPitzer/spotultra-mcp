import type { AuthenticationResult } from "@azure/msal-node";
import { SelectedAccountCache } from "./accounts.js";
import { authenticationConfig } from "./config.js";
import { refusal } from "./errors.js";
import { MsalOperationLane } from "./operations.js";
import { createRuntime, type AuthenticationRuntime } from "./runtime.js";
import { readSelection, selectionKey } from "./selection.js";
import type { AccountSelection, AuthenticationIdentity, AuthenticationInput } from "./types.js";

const { errors } = authenticationConfig;

export function createSession(input: AuthenticationInput) {
  const accounts = new SelectedAccountCache();
  const cacheOperations = new MsalOperationLane();
  let runtimePromise: Promise<AuthenticationRuntime> | undefined;
  let pinnedSelection: string | undefined;
  let managementActive = false;
  let selectionGeneration = 0;
  const grants = new Map<string, readonly string[]>();
  const grantKey = (selection: string, resource: string): string => JSON.stringify([selection, resource]);
  const keep = (selection: AccountSelection, resource: string, result: AuthenticationResult): void => {
    if (Array.isArray(result.scopes)) grants.set(grantKey(selectionKey(selection), resource), Object.freeze([...result.scopes]));
  };

  function runtime(identity: AuthenticationIdentity): Promise<AuthenticationRuntime> {
    if (!runtimePromise) {
      const pending: Promise<AuthenticationRuntime> = createRuntime(input, identity).catch((error: unknown) => {
        if (runtimePromise === pending) {
          runtimePromise = undefined;
          accounts.clear();
        }
        throw error;
      });
      runtimePromise = pending;
    }
    return runtimePromise;
  }

  async function manage<T>(assertActive: () => void, deadline: AbortSignal, action: () => Promise<T>): Promise<T> {
    return cacheOperations.run(deadline, async () => {
      assertActive();
      managementActive = true;
      selectionGeneration += 1;
      accounts.clear();
      grants.clear();
      try {
        return await action();
      } finally {
        managementActive = false;
      }
    });
  }

  async function selectedAccount(identity: AuthenticationIdentity, assertActive: () => void, generation: number): Promise<{ selection: AccountSelection; assertSelection: () => void }> {
    const selection = await readSelection(identity, input.settings.cache.metadata_max_bytes);
    assertActive();
    if (managementActive || selectionGeneration !== generation) {
      throw refusal(errors.selection_changed);
    }
    if (!selection) throw refusal(errors.login_required);
    const key = selectionKey(selection);
    if (pinnedSelection !== undefined && pinnedSelection !== key) {
      throw refusal(errors.account_changed);
    }
    pinnedSelection = key;
    return {
      selection,
      assertSelection: () => {
        assertActive();
        if (managementActive || selectionGeneration !== generation || pinnedSelection !== key) {
          throw refusal(errors.selection_changed);
        }
      },
    };
  }

  function begin(assertActive: () => void): number {
    assertActive();
    if (managementActive) throw refusal(errors.operation_in_progress);
    return selectionGeneration;
  }

  function pin(selection: AccountSelection): void {
    pinnedSelection = selectionKey(selection);
  }

  function resetRuntime(): void {
    accounts.clear();
    runtimePromise = undefined;
  }

  function granted(resource: string): readonly string[] | undefined {
    return pinnedSelection === undefined ? undefined : grants.get(grantKey(pinnedSelection, resource));
  }

  return {
    begin,
    selectedAccount,
    runtime,
    manage,
    run: <T>(deadline: AbortSignal, action: () => Promise<T>) => cacheOperations.run(deadline, action),
    resolveAccount: accounts.resolve.bind(accounts),
    invalidateAccount: accounts.invalidate.bind(accounts),
    seedAccount: accounts.seed.bind(accounts),
    generation: () => selectionGeneration,
    pin,
    resetRuntime,
    keep,
    granted,
  };
}

export type SilentSession = Pick<ReturnType<typeof createSession>,
  "begin" | "selectedAccount" | "run" | "runtime" | "resolveAccount" | "invalidateAccount" | "keep">;

export type InteractiveSession = Pick<ReturnType<typeof createSession>,
  "manage" | "runtime" | "resolveAccount" | "generation" | "pin" | "seedAccount" | "keep" | "resetRuntime">;
