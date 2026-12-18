import { blogAdminContent } from "./admin-content.ts";
import { blogAdminOps } from "./admin-ops.ts";
import { blogAdminSettings } from "./admin-settings.ts";
import { blogPublic } from "./public.ts";

export const blogTranslations = {
  ...blogPublic,
  ...blogAdminContent,
  ...blogAdminOps,
  ...blogAdminSettings,
} as const;
