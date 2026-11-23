import { pathsOverlap, requestMemberPaths } from "../controls/credentials.js";
import type { DiscriminatorDefinition, RequestBodySection, RequestSection, RequiredWrapper, ResponseVariant } from "../model/types.js";
import { TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";

export function validatePostReadPaginationTargets(
  variants: readonly ResponseVariant[],
  queryParameters: RequestSection | null,
  body: RequestBodySection | null,
  discriminators: readonly DiscriminatorDefinition[],
  wrappers: readonly RequiredWrapper[],
): void {
  const queryNames = new Set((queryParameters?.members ?? []).map((member) => member.name));
  const bodyPaths = body?.members === undefined ? [] : requestMemberPaths(body.members);
  const controlPaths = [
    ...discriminators.flatMap((definition) => [definition.path, ...definition.branches.flatMap((branch) => branch.members)]),
    ...wrappers.map((wrapper) => wrapper.path),
  ];
  for (const variant of variants) {
    const pagination = variant.pagination;
    if (pagination === undefined) {continue;}
    if (pagination.tokenQueryParameter !== undefined && queryNames.has(pagination.tokenQueryParameter)) {fail();}
    if (pagination.tokenBodyMember !== undefined) {
      if (body === null || body.root.type !== TYPES.object || body.members === undefined) {fail();}
      if ([...bodyPaths, ...controlPaths].some((path) => pathsOverlap(path, pagination.tokenBodyMember as string))) {fail();}
    }
  }
}
