import type { AssertExactDictionary } from "@openrin/i18n";
import type { blogTranslations as enBlogTranslations } from "../en/index.ts";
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

type _ExactZhCN = AssertExactDictionary<typeof enBlogTranslations, typeof blogTranslations>;
void (null as unknown as _ExactZhCN);
