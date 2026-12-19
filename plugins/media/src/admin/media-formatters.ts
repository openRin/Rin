import { isModuleEnabled } from "@openrin/admin-runtime";
import type { MediaReferenceDTO } from "@openrin/contracts";
import type { TranslateFn } from "@openrin/i18n";
import { FileText, Globe, Link2, Sparkles, User } from "lucide-vue-next";
import type { Router } from "vue-router";

export function formatBytes(bytes: number, fixedKb = false): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024)
    return `${fixedKb ? (bytes / 1024).toFixed(1) : Math.ceil(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function refIcon(kind: MediaReferenceDTO["kind"]) {
  switch (kind) {
    case "entry":
      return FileText;
    case "moment":
      return Sparkles;
    case "friend":
    case "friends_notice":
      return Link2;
    case "user_avatar":
      return User;
    default:
      return Globe;
  }
}

export function formatRefLabel(t: TranslateFn, refItem: MediaReferenceDTO): string {
  switch (refItem.kind) {
    case "entry":
      return t("adminMedia.refEntry", { label: refItem.label });
    case "moment":
      return t("adminMedia.refMoment", { label: refItem.label });
    case "friend":
      return t("adminMedia.refFriend", { label: refItem.label });
    case "user_avatar":
      return t("adminMedia.refUserAvatar", { label: refItem.label });
    case "site_avatar":
      return t("adminMedia.refSiteAvatar");
    case "site_favicon":
      return t("adminMedia.refSiteFavicon");
    case "site_footer":
      return t("adminMedia.refSiteFooter");
    case "friends_notice":
      return t("adminMedia.refFriendsNotice");
    case "comment":
      return `${t("adminModules.mod_comments")}: ${refItem.label}`;
    case "setting":
      return `${t("admin.settings")}: ${refItem.label}`;
    default:
      return refItem.label;
  }
}

export function navigateToRef(router: Router, refItem: MediaReferenceDTO): void {
  switch (refItem.kind) {
    case "entry":
      if (refItem.id) void router.push(`/entries/${refItem.id}`);
      break;
    case "friend":
      if (isModuleEnabled("friends")) {
        void router.push({
          path: "/friends",
          ...(refItem.id ? { query: { highlight: String(refItem.id) } } : {}),
        });
      }
      break;
    case "moment":
      if (isModuleEnabled("moments")) {
        void router.push("/moments");
      }
      break;
    case "user_avatar":
      void router.push("/users");
      break;
    case "site_avatar":
    case "site_favicon":
    case "site_footer":
      void router.push("/settings");
      break;
    case "friends_notice":
      if (isModuleEnabled("friends")) {
        void router.push("/friends");
      }
      break;
  }
}
