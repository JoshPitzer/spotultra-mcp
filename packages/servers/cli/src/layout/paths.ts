import { isObject, pattern, shared } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import { layoutConfig as layout } from "./config.js";

export type SubjectKind = keyof typeof layout.subjects;

export interface Subject {
  readonly kind: SubjectKind;
  readonly identity: readonly string[];
}

const guid = pattern(shared.patterns.uuid);

function subjectKind(value: unknown): value is SubjectKind {
  return typeof value === "string" && Object.hasOwn(layout.subjects, value);
}

export function isGuid(value: unknown): value is string {
  return typeof value === "string" && guid.test(value);
}

export function parseSubject(value: unknown, name: string): Subject {
  if (!isObject(value)) refuse(errors.input_invalid, name);
  const kind = value[layout.subject_kind_field];
  if (!subjectKind(kind)) refuse(errors.input_invalid, name);
  const fields: readonly string[] = layout.subjects[kind].identity;
  const allowed = [layout.subject_kind_field, ...fields];
  if (Object.keys(value).some((key) => !allowed.includes(key))) refuse(errors.input_invalid, name);
  const identity = fields.map((field) => {
    const given = value[field];
    const valid = field === layout.kind_field ? typeof given === "string" && layout.project_kinds.includes(given) : isGuid(given);
    if (!valid) refuse(errors.input_invalid, field);
    return given as string;
  });
  return { kind, identity };
}

export function subjectFolder(subject: Subject): readonly string[] {
  return [...layout.subjects[subject.kind].downloads, ...subject.identity];
}

export function subjectKey(subject: Subject): string {
  return subjectFolder(subject).join(layout.path_separator);
}

export function workFolder(subject: Subject): readonly string[] {
  return [...layout.subjects[subject.kind].catalog, ...subject.identity, layout.work_folder];
}

export function stepName(step: number): string {
  return String(step).padStart(layout.step_digits, layout.step_pad);
}

export function runFolder(subject: Subject): readonly string[] {
  return [...subjectFolder(subject), layout.run_folder];
}

export function stepFolder(subject: Subject, step: number): readonly string[] {
  return [...runFolder(subject), stepName(step)];
}

export function outcomeFile(subject: Subject): readonly string[] {
  return [...subjectFolder(subject), layout.outcome_file];
}

export function payloadFolder(subject: Subject, name: readonly string[]): readonly string[] {
  return [...workFolder(subject), layout.payload_folder, ...name];
}

export function itemFolder(subject: Subject, item: string): readonly string[] {
  return [...subjectFolder(subject), item];
}

export const places: Readonly<Record<keyof typeof layout.item, readonly string[]>> = layout.item;

export function relativePath(text: string): readonly string[] {
  return text.split(layout.path_separator);
}

export function plainSegments(text: string): readonly string[] | undefined {
  const segments = relativePath(text);
  return segments.every((segment) => segment.length > 0 && segment !== shared.paths.current_segment && segment !== shared.paths.parent_segment) ? segments : undefined;
}

export function workspacePlace(workspace: string): readonly string[] {
  return [...layout.workspaces, workspace, layout.workspace_file];
}

export function connectionListPlace(): readonly string[] {
  return layout.connection_list;
}

export function workspaceListPlace(): readonly string[] {
  return layout.workspace_list;
}

export function capacityListPlace(): readonly string[] {
  return layout.capacity_list;
}

export function rawFolder(name: string): readonly string[] {
  return [layout.raw_folder, name];
}

export function jsonFile(name: string): string {
  return name + layout.json_extension;
}
