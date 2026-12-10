import type { ApplicationConfiguration, RuntimeSettings } from "../configuration/types.js";
import launcherConfig from "../../config/shared/launcher.json" with { type: "json" };

type StyleName = keyof typeof launcherConfig.styles;

interface QuotingStyle {
  readonly plain: { readonly source: string; readonly flags: string };
  readonly open: string;
  readonly close: string;
  readonly escapes: readonly { readonly find: string; readonly replace: string }[];
}

interface LauncherSettings {
  readonly default_style: StyleName;
  readonly platforms: Readonly<Partial<Record<NodeJS.Platform, StyleName>>>;
  readonly styles: Readonly<Record<StyleName, QuotingStyle>>;
}

const launcher = launcherConfig as LauncherSettings;

function styleFor(platform: NodeJS.Platform): QuotingStyle {
  return launcher.styles[launcher.platforms[platform] ?? launcher.default_style];
}

export function quoteArgument(value: string, platform: NodeJS.Platform = process.platform): string {
  const style = styleFor(platform);
  if (new RegExp(style.plain.source, style.plain.flags).test(value)) return value;
  const body = style.escapes.reduce((text, escape) => text.replaceAll(escape.find, escape.replace), value);
  return style.open + body + style.close;
}

export function launcherFor(settings: RuntimeSettings, entryPath: string, platform: NodeJS.Platform = process.platform): string {
  return settings.onboarding.server.command + settings.onboarding.program_separator + quoteArgument(entryPath, platform);
}

export function programFor(configuration: ApplicationConfiguration): string {
  return launcherFor(configuration.settings, configuration.entry_path);
}
