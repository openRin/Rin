import type { TranslationSections } from "@openrin/i18n";
import { blogAdminContent } from "./admin-content.ts";
import { blogAdminOps } from "./admin-ops.ts";
import { blogAdminSettings } from "./admin-settings.ts";
import { blogPublic } from "./public.ts";

export const blogTranslations: TranslationSections = {
  ...blogPublic,
  ...blogAdminContent,
  ...blogAdminOps,
  ...blogAdminSettings,
};
