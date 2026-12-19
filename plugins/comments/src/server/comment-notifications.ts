import type { CommentDTO, CommentStatus, StoredCommentsConfig } from "@openrin/blog-core/contracts";
import type { RinEnv } from "@openrin/server";
import { resolveTaskQueue } from "@openrin/server/bindings";
import { type BackgroundTaskPayload, enqueueTaskBatch } from "@openrin/server/task-queue";
import {
  loadCommentNotificationSettings,
  loadHydratedComments,
} from "./comment-notifications-query.ts";
import { resolveCommentAvatar } from "./gravatar.ts";
import { truncateCommentExcerpt } from "./notification-vars.ts";

export interface PublicCommentParentRow {
  id: number;
  guest_name: string;
  guest_email: string;
  user_id: number | null;
  content: string;
  user_display_name: string | null;
  parent_user_email: string | null;
  parent_user_role: string | null;
}

export const buildReplyNoticeIdempotencyKey = (commentId: number, email: string): string =>
  `comment-reply-${commentId}-${email.trim().toLowerCase()}`;

export const buildApprovedNoticeIdempotencyKey = (commentId: number, email: string): string =>
  `comment-approved-${commentId}-${email.trim().toLowerCase()}`;

const isSameCommenter = (
  aEmail: string,
  aUid: number | null,
  bEmail: string,
  bUid: number | null,
): boolean =>
  (aUid !== null && bUid !== null && aUid === bUid) ||
  Boolean(aEmail && bEmail && aEmail.toLowerCase() === bEmail.toLowerCase());

const makeTask = (
  event: string,
  siteOrigin: string,
  payload: Record<string, unknown>,
): BackgroundTaskPayload => ({
  type: "notifications:dispatch",
  data: { event, siteOrigin, payload },
});

const makeReplyTask = (
  dto: CommentDTO,
  recipientEmail: string,
  siteOrigin: string,
  meta: {
    dedupeAgainstAdminChannel: boolean;
    entrySlug: string;
    entryPath?: string;
    entryTitle: string;
    entryType: string;
    parentAuthor: string;
    parentContent: string;
  },
): BackgroundTaskPayload =>
  makeTask("comment.replyNotice", siteOrigin, {
    comment: dto,
    recipientEmail,
    idempotencyKey: buildReplyNoticeIdempotencyKey(dto.id, recipientEmail),
    isReply: true,
    ...meta,
  });

export async function enqueuePublicCommentNotifications(
  env: RinEnv,
  input: {
    readonly dto: CommentDTO;
    readonly status: CommentStatus;
    readonly isAdmin: boolean;
    readonly authorEmail: string;
    readonly authorUserId: number | null;
    readonly entrySlug: string;
    readonly entryPath?: string;
    readonly entryTitle: string;
    readonly entryType: string;
    readonly parentRow: PublicCommentParentRow | null;
    readonly commentsCfg: StoredCommentsConfig;
    readonly siteOrigin: string;
  },
): Promise<void> {
  if (!resolveTaskQueue(env)) return;
  const {
    dto,
    status,
    isAdmin,
    entrySlug,
    entryPath,
    entryTitle,
    entryType,
    parentRow,
    siteOrigin,
  } = input;
  const isReply = dto.parentId !== null;
  const parentAuthor = parentRow
    ? (parentRow.user_display_name || parentRow.guest_name || "").trim()
    : "";
  const parentContent = parentRow ? truncateCommentExcerpt(parentRow.content) : "";
  const tasks: BackgroundTaskPayload[] = [];

  if (!isAdmin) {
    const event =
      status === "pending" ? "comment.pending" : isReply ? "comment.replied" : "comment.created";
    tasks.push(
      makeTask(event, siteOrigin, {
        comment: dto,
        entrySlug,
        ...(entryPath ? { entryPath } : {}),
        entryTitle,
        entryType,
        isReply,
        ...(isReply ? { parentAuthor, parentContent } : {}),
      }),
    );
  }

  if (status === "approved" && isReply && input.commentsCfg.notifyOnReply && parentRow) {
    const parentEmail = (parentRow.parent_user_email || parentRow.guest_email || "").trim();
    const skipAdmin = !isAdmin && parentRow.parent_user_role === "admin";
    const skipSelf = isSameCommenter(
      input.authorEmail.trim(),
      input.authorUserId,
      parentEmail,
      parentRow.user_id,
    );
    if (parentEmail && !skipSelf && !skipAdmin) {
      tasks.push(
        makeReplyTask(dto, parentEmail, siteOrigin, {
          dedupeAgainstAdminChannel: !isAdmin,
          entrySlug,
          ...(entryPath ? { entryPath } : {}),
          entryTitle,
          entryType,
          parentAuthor,
          parentContent,
        }),
      );
    }
  }

  if (tasks.length > 0) await enqueueTaskBatch(env, tasks).catch(() => {});
}

export async function enqueueApprovedCommentNotifications(
  db: D1Database,
  env: RinEnv,
  commentIds: readonly number[],
  siteOrigin: string,
  options?: {
    readonly sendApprovalNotice?: boolean;
    readonly sendReplyNotice?: boolean;
    readonly actorUserId?: number | null;
    readonly actorEmail?: string;
    readonly skipParentAdmin?: boolean;
    readonly dedupeAgainstAdminChannel?: boolean;
  },
): Promise<void> {
  const uniqueIds = [...new Set(commentIds)].filter((id) => Number.isFinite(id) && id > 0);
  if (uniqueIds.length === 0 || !resolveTaskQueue(env)) return;

  const { commentsCfg, defaultLocale } = await loadCommentNotificationSettings(db);
  const sendApproval = (options?.sendApprovalNotice ?? true) && commentsCfg.notifyOnApproval;
  const sendReply = (options?.sendReplyNotice ?? true) && commentsCfg.notifyOnReply;
  if (!sendApproval && !sendReply) return;

  const { rows, titlesByEntry } = await loadHydratedComments(db, uniqueIds);
  if (rows.length === 0) return;

  const skipParentAdmin = options?.skipParentAdmin ?? true;
  const dedupeAdminChannel = options?.dedupeAgainstAdminChannel ?? true;
  const tasks: BackgroundTaskPayload[] = [];

  for (const r of rows) {
    if (r.status !== "approved") continue;
    const trs = titlesByEntry.get(r.entry_id) ?? [];
    const entryTitle =
      trs.find((tr) => tr.locale === defaultLocale && tr.title.trim())?.title.trim() ||
      trs.find((tr) => tr.title.trim())?.title.trim() ||
      r.entry_slug;
    const dto: CommentDTO = {
      id: r.id,
      entryId: r.entry_id,
      parentId: r.parent_id,
      authorName: r.user_display_name || r.guest_name || "Guest",
      authorAvatar: resolveCommentAvatar(r.user_avatar, r.user_email || r.guest_email, commentsCfg),
      authorWebsite: r.guest_website || null,
      isRegisteredUser: Boolean(r.user_id),
      content: r.content,
      status: r.status as CommentStatus,
      createdAt: r.created_at,
    };
    const authorEmail = (r.user_email || r.guest_email || options?.actorEmail || "").trim();
    const authorUid = r.user_id ?? options?.actorUserId ?? null;

    if (sendApproval && r.user_role !== "admin" && authorEmail) {
      tasks.push(
        makeTask("comment.approvedNotice", siteOrigin, {
          comment: dto,
          recipientEmail: authorEmail,
          idempotencyKey: buildApprovedNoticeIdempotencyKey(r.id, authorEmail),
          dedupeAgainstAdminChannel: false,
          entrySlug: r.entry_slug,
          entryTitle,
          entryType: r.entry_type,
          isReply: r.parent_id !== null,
        }),
      );
    }

    if (sendReply && r.parent_id !== null && r.parent_comment_id !== null) {
      const parentEmail = (r.parent_user_email || r.parent_guest_email || "").trim();
      const selfReply = isSameCommenter(authorEmail, authorUid, parentEmail, r.parent_user_id);
      if (parentEmail && !selfReply && !(skipParentAdmin && r.parent_user_role === "admin")) {
        tasks.push(
          makeReplyTask(dto, parentEmail, siteOrigin, {
            dedupeAgainstAdminChannel: dedupeAdminChannel,
            entrySlug: r.entry_slug,
            entryTitle,
            entryType: r.entry_type,
            parentAuthor: (r.parent_user_display_name || r.parent_guest_name || "").trim(),
            parentContent: truncateCommentExcerpt(r.parent_content ?? ""),
          }),
        );
      }
    }
  }

  if (tasks.length > 0) await enqueueTaskBatch(env, tasks).catch(() => {});
}
