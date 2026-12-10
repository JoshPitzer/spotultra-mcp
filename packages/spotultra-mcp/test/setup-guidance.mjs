import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { loadSetupGuidance } from "../dist/onboarding/guidance.js";

const index = JSON.parse(await readFile(new URL("../config/setup/index.json", import.meta.url), "utf8"));

export const sections = index.topics;

export async function oneSection(cli, name) {
  return loadSetupGuidance(pathToFileURL(cli).href, name);
}

export async function everySection(cli) {
  const entry = pathToFileURL(cli).href;
  return (await Promise.all(sections.map((section) => loadSetupGuidance(entry, section.name)))).join("");
}
