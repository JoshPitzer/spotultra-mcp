import type { AccountInfo } from "@azure/msal-node";
import { GatewayError } from "@spotultra/gateway-core";
import type { AuthenticationRuntime } from "./runtime.js";
import { selectionKey } from "./selection.js";
import type { AccountSelection } from "./types.js";

interface AccountEntry {
  readonly runtime: AuthenticationRuntime;
  readonly selection: string;
  readonly generation: number;
  readonly promise: Promise<AccountInfo>;
}

function checkAccount(account: AccountInfo | null, selection: AccountSelection): AccountInfo {
  if (!account || account.homeAccountId !== selection.homeAccountId || account.tenantId.toLowerCase() !== selection.tenantId) {
    throw new GatewayError("auth_login_required", "Sign in explicitly before using authenticated Microsoft upstreams.");
  }
  return account;
}

export class SelectedAccountCache {
  private entry: AccountEntry | undefined;

  clear(): void {
    this.entry = undefined;
  }

  invalidate(runtime: AuthenticationRuntime, selection: AccountSelection, generation: number): void {
    if (this.matches(runtime, selectionKey(selection), generation)) this.clear();
  }

  seed(runtime: AuthenticationRuntime, selection: AccountSelection, generation: number, account: AccountInfo): void {
    this.entry = { runtime, selection: selectionKey(selection), generation, promise: Promise.resolve(checkAccount(account, selection)) };
  }

  resolve(runtime: AuthenticationRuntime, selection: AccountSelection, generation: number): Promise<AccountInfo> {
    const key = selectionKey(selection);
    if (this.matches(runtime, key, generation)) return this.entry!.promise;
    const promise = Promise.resolve().then(async () => checkAccount(
      await runtime.app.getTokenCache().getAccountByHomeId(selection.homeAccountId),
      selection,
    ));
    const entry: AccountEntry = { runtime, selection: key, generation, promise };
    this.entry = entry;
    void promise.catch(() => {
      if (this.entry === entry) this.clear();
    });
    return promise;
  }

  private matches(runtime: AuthenticationRuntime, selection: string, generation: number): boolean {
    return this.entry?.runtime === runtime && this.entry.selection === selection && this.entry.generation === generation;
  }
}
