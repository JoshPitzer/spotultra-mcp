export const guid = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;

export function project(kind = "semantic-models", number = 1) {
  return { kind: "project", project_kind: kind, project: guid(number) };
}
