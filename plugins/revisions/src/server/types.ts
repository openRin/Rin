export type RevisionReason = "save" | "before-restore";

export interface RevisionListItemDTO {
  id: number;
  entryId: number;
  locale: string;
  title: string;
  reason: string;
  authorId: number | null;
  authorName: string | null;
  contentLength: number;
  createdAt: string;
}

export interface RevisionDetailDTO {
  id: number;
  entryId: number;
  locale: string;
  title: string;
  summary: string;
  contentMd: string;
  reason: string;
  authorId: number | null;
  authorName: string | null;
  createdAt: string;
}

export interface RestoreRevisionResponseDTO {
  ok: boolean;
  entryId: number;
  revisionId: number;
  locale: string;
  title: string;
  summary: string;
  contentMd: string;
  cacheEpoch: number;
}
