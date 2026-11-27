import { dataConfig } from "./config.js";

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === dataConfig.process.dead_process_error);
  }
}
