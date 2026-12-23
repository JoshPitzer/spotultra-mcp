import type { Language, Route } from "./types.js";

export function routeFor(language: Language, query: string): Route {
  return language.routes.find((route) => route.when === undefined || route.when.test(query))!;
}
