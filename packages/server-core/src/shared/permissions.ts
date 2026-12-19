export type ScopeCondition =
  | { readonly context: string }
  | { readonly input: string; readonly equals: string }
  | { readonly input: string; readonly present: true }
  | { readonly input: string; readonly nonempty: true };

export interface ScopeGroup {
  readonly any_of: readonly string[];
  readonly when?: ScopeCondition;
  readonly item_type_from?: string;
}

export type DelegatedScopes =
  | { readonly kind: "required"; readonly all_of: readonly ScopeGroup[] }
  | { readonly kind: "none" | "unspecified" | "inherited" | "application_only" };
