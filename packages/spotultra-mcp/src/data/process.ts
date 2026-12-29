import { dataConfig } from "./config.js";

export function processId(name: string): number | undefined {
  const pid = Number(name);
  return Number.isSafeInteger(pid) && pid > 0 && String(pid) === name ? pid : undefined;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === dataConfig.process.dead_process_error);
  }
}
