import * as v from "./validate.ts";

export const PLUGIN_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,48}$/;

function isSafeRelativePluginPath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("/") || trimmed.includes("\\")) return false;
  return !trimmed.split("/").some((seg) => seg === "..");
}

export const PluginRelativePathSchema = v.pipe(
  v.string(),
  v.trim(),
  v.minLength(1),
  v.check(isSafeRelativePluginPath, "Plugin path must be relative without '..'"),
);

export const RinPluginManifestSchema = v.object({
  id: v.pipe(
    v.string(),
    v.trim(),
    v.regex(PLUGIN_ID_REGEX, "Plugin id must be 2-49 lowercase alphanumeric/hyphen characters"),
  ),
  kind: v.picklist(["theme", "module"]),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  description: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(240)), ""),
  version: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(32)), "0.1.0"),
  author: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(80)), "Community"),
  entry: PluginRelativePathSchema,
  meta: v.optional(PluginRelativePathSchema),
  styles: v.optional(PluginRelativePathSchema),
  defaultEnabled: v.optional(v.boolean(), true),
});

export type RinPluginManifest = v.InferOutput<typeof RinPluginManifestSchema>;

export interface RinPluginHtmlContext {
  siteName: string;
  locale: string;
  pathname: string;
}

export interface RinFeatureModulePlugin {
  id: string;
  name: string;
  description?: string;
  version?: string;
  defaultEnabled?: boolean;
  navItem?: {
    label: string;
    path: string;
  };
  createApiRoutes?: () => unknown;
  headHtml?: (ctx: RinPluginHtmlContext) => string;
  bodyEndHtml?: (ctx: RinPluginHtmlContext) => string;
}
