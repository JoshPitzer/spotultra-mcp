import { planningConfig } from "./config.js";

export function ref(...parts: string[]): string {
  return parts.join(planningConfig.refs.separator);
}

export function inputReference(owner: string, member: string): string {
  return ref(owner, member);
}

export function itemReference(step: string, item: number): string {
  return ref(step, String(item));
}

export function ownListRef(step: string): string {
  return ref(step, planningConfig.refs.own_list);
}
