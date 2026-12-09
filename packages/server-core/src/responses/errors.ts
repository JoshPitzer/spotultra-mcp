import { responsesConfig } from "./config.js";

const { diagnostics } = responsesConfig;

export class ContractViolation extends Error {

  constructor(readonly path?: string, readonly declaredPath?: string) {super(diagnostics.violation_message);}
}

export class InvalidRequest extends Error {}

export class BudgetExhausted extends Error {}

export function projectAtPath<T>(path: string, work: () => T): T {
  try {return work();}
  catch (error) {
    if (error instanceof ContractViolation && error.path === undefined) {
      throw new ContractViolation(path);
    }
    throw error;
  }
}
