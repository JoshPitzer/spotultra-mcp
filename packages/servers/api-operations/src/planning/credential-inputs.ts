import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, isArrayMember, isUnder, requestAddress, requestsConfig, secretGuidance, secretInputsNotice, ARRAY_MEMBER_PREFIX, shared, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { choiceRefAt } from "./references.js";
import { formInvalid } from "./request.js";
import type { Answer, PlanningForm, Question } from "./types.js";

const { errors } = planningConfig;
const reasons = errors.reasons;

export class CredentialInputs {
  private readonly secrets = new Map<string, string>();
  private readonly secretChoices = new Map<string, readonly string[]>();

  constructor(private readonly given: Readonly<Record<string, Answer>>) {}

  secretInputsForPlan() {
    return [...this.secrets].map(([key, when]) => ({ key, when }));
  }

  sqlTokenSets(context: StepContext, presets: Map<string, { value: JsonValue; answer?: Answer }>): void {
    for (const member of context.loaded.document[KEYS.members]) {
      const fill = context.form.sqlToken(member[KEYS.member]);
      const address = requestAddress(member[KEYS.member]);
      if (fill?.sets === undefined || address === undefined || isArrayMember(member[KEYS.member])) continue;
      const key = ref(context.key, member[KEYS.member]);
      if (!Object.hasOwn(this.given, key) || this.given[key]!.value !== fill.marker) continue;
      for (const set of fill.sets) {
        const target = address.section + shared.addresses.location_separator + set.member;
        const stated = Object.hasOwn(this.given, ref(context.key, target)) ? this.given[ref(context.key, target)] : undefined;
        if (stated !== undefined && stated.value !== set.value) formInvalid(ref(context.key, target), interleave(reasons.sql_token_condition, [String(set.value)]), { violations: [{ ref: ref(context.key, target), code: requestsConfig.violations.codes.sql_token_condition }] });
        if (stated === undefined) presets.set(target, { value: set.value });
      }
    }
  }

  sqlTokenSiblings(context: StepContext): void {
    for (const member of context.loaded.document[KEYS.members]) {
      const fill = context.form.sqlToken(member[KEYS.member]);
      if (fill === undefined) continue;
      const key = ref(context.key, member[KEYS.member]);
      const given = Object.hasOwn(this.given, key) ? this.given[key]! : undefined;
      if (given === undefined) continue;
      const marker = ARRAY_MEMBER_PREFIX;
      const at = member[KEYS.member].lastIndexOf(marker);
      const scope = at < 0 ? member[KEYS.member].slice(0, member[KEYS.member].indexOf(shared.addresses.location_separator) + shared.addresses.location_separator.length) : member[KEYS.member].slice(0, at + marker.length);
      const filled = (given.per_element === true && Array.isArray(given.value) ? given.value : [given.value]).map((value) => value === fill.marker);
      const siblingAt = (name: string, index: number): boolean => {
        const sibling = Object.hasOwn(this.given, ref(context.key, scope + name)) ? this.given[ref(context.key, scope + name)]! : undefined;
        if (sibling === undefined) return false;
        const values = sibling.per_element === true && Array.isArray(sibling.value) ? sibling.value : [sibling.value];
        return values[index] !== undefined && values[index] !== null;
      };
      filled.forEach((isFilled, index) => {
        if (!isFilled) return;
        for (const name of fill.absent ?? []) if (siblingAt(name, index)) formInvalid(ref(context.key, scope + name), interleave(reasons.sql_token_absent, [name]), { violations: [{ ref: ref(context.key, scope + name), code: requestsConfig.violations.codes.sql_token_condition }] });
        for (const name of fill.present ?? []) if (!siblingAt(name, index)) formInvalid(ref(context.key, scope + name), interleave(reasons.sql_token_present, [name]), { violations: [{ ref: ref(context.key, scope + name), code: requestsConfig.violations.codes.sql_token_condition }] });
      });
    }
  }

  secretInputs(context: StepContext): void {
    const found = context.loaded.document[KEYS.members].flatMap((member) => {
      const when = context.form.secretInput(member[KEYS.member]);
      return when === undefined ? [] : [{ member: member[KEYS.member], key: ref(context.key, member[KEYS.member]), when }];
    });
    for (const entry of found) this.secrets.set(entry.key, entry.when);
    for (const choice of context.loaded.document[KEYS.choices] ?? []) {
      const opened = found.filter((entry) => choice[KEYS.branches].some((branch) => branch[KEYS.members].some((member) => isUnder(entry.member, member)))).map((entry) => entry.key);
      if (!opened.length) continue;
      const selectedBy = choice[KEYS.selected_by];
      const asked = [choiceRefAt(context.key, choice[KEYS.at]), ...(typeof selectedBy === "object" ? [ref(context.key, selectedBy[KEYS.member])] : [])];
      for (const key of asked) this.secretChoices.set(key, [...new Set([...this.secretChoices.get(key) ?? [], ...opened])]);
    }
  }

  private secretNotice(key: string): JsonObject {
    const opened = this.secretChoices.get(key) ?? [];
    const concerned = [...this.secrets].filter(([secret]) => isUnder(secret, key) || opened.includes(secret)).map(([secret, when]) => ({ key: secret, when }));
    return secretInputsNotice(concerned, requestsConfig.secrets.reply.ref);
  }

  withSecretNotice<T extends { readonly ref: string }>(entry: T): T {
    return { ...entry, ...this.secretNotice(entry.ref) };
  }

  questionWithSecretNotice(question: Question): Question {
    const { ref: key, kind, ask, why, ...rest } = question;
    return { ref: key, kind, ask, why, ...this.secretNotice(key), ...rest };
  }

  secretAnswer(form: PlanningForm, member: string, key: string, answer: Answer): void {
    if (form.secret(member, answer.value ?? null) !== true) return;
    formInvalid(key, requestsConfig.secrets.refused, { violations: [{ ref: key, code: requestsConfig.violations.codes.secret_refused }], ...secretGuidance() });
  }
}
