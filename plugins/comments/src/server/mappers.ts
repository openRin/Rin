import type {
  AdminCommentDTO,
  AdminCommentEntrySummaryDTO,
  CommentDTO,
  CommentStatus,
  StoredCommentsConfig,
} from "@openrin/blog-core/contracts";
import type { TableRow } from "@openrin/db";
import { resolveCommentAvatar } from "./gravatar.ts";
import { DEFAULT_COMMENTS_CONFIG } from "./settings.ts";

export interface PublicCommentRow extends TableRow<"comments"> {
  user_display_name: string | null;
  user_avatar: string | null;
}

export interface AdminCommentRow {
  id: number;
  entry_id: number;
  entry_slug: string;
  entry_type?: "post" | "page";
  entry_title: string;
  parent_id: number | null;
  user_id: number | null;
  user_display_name: string | null;
  user_avatar: string | null;
  guest_name: string;
  guest_email: string;
  guest_website: string;
  content: string;
  status: CommentStatus;
  created_at: string;
}

export interface EntrySummaryRow {
  entry_id: number;
  entry_slug: string;
  entry_type: "post" | "page";
  entry_title: string;
  total_count: number;
  pending_count: number;
  approved_count: number;
  rejected_count: number;
  latest_comment_at: string;
}

export function sanitizeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function mapPublicCommentRow(
  r: PublicCommentRow,
  cfg: StoredCommentsConfig = DEFAULT_COMMENTS_CONFIG,
): CommentDTO {
  return {
    id: r.id,
    entryId: r.entry_id,
    parentId: r.parent_id,
    authorName: r.user_display_name ?? (r.guest_name || "Guest"),
    authorAvatar: resolveCommentAvatar(r.user_avatar, r.guest_email, cfg),
    authorWebsite: r.guest_website || null,
    isRegisteredUser: Boolean(r.user_id),
    content: r.content,
    status: r.status as CommentStatus,
    createdAt: r.created_at,
  };
}

export function mapAdminCommentRow(
  r: AdminCommentRow,
  cfg: StoredCommentsConfig = DEFAULT_COMMENTS_CONFIG,
): AdminCommentDTO {
  return {
    id: r.id,
    entryId: r.entry_id,
    entrySlug: r.entry_slug,
    entryTitle: r.entry_title,
    entryType: r.entry_type ?? "post",
    parentId: r.parent_id,
    authorName: r.user_display_name ?? (r.guest_name || "Guest"),
    authorAvatar: resolveCommentAvatar(r.user_avatar, r.guest_email, cfg),
    authorWebsite: r.guest_website || null,
    guestEmail: r.guest_email,
    isRegisteredUser: Boolean(r.user_id),
    content: r.content,
    status: r.status,
    createdAt: r.created_at,
  };
}

export function mapEntrySummaryRow(r: EntrySummaryRow): AdminCommentEntrySummaryDTO {
  return {
    entryId: r.entry_id,
    entrySlug: r.entry_slug,
    entryTitle: r.entry_title,
    entryType: r.entry_type,
    totalCount: Number(r.total_count ?? 0),
    pendingCount: Number(r.pending_count ?? 0),
    approvedCount: Number(r.approved_count ?? 0),
    rejectedCount: Number(r.rejected_count ?? 0),
    latestCommentAt: r.latest_comment_at,
  };
}
