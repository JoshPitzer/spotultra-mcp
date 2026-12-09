import { planningConfig } from "./config.js";

export function ref(...parts: string[]): string {
  return parts.join(planningConfig.refs.separator);
}

export function inputReference(owner: string, member: string): string {
  return ref(owner, member);
}

export function referenceMember(reference: string, owner: string): string | undefined {
  const prefix = ref(owner, "");
  return reference.startsWith(prefix) ? reference.slice(prefix.length) : undefined;
}

export function itemReference(step: string, item: number): string {
  return ref(step, String(item));
}

export function ownListRef(step: string): string {
  return ref(step, planningConfig.refs.own_list);
}
