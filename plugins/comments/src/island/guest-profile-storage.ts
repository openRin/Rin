import { getStorage, readStorageJson, writeStorageJson } from "./storage-util.ts";

export const COMMENT_GUEST_PROFILE_KEY = "rin-comment-guest-profile";

export interface GuestCommentProfile {
  guestName: string;
  guestEmail: string;
  guestWebsite: string;
}

const emptyProfile = (): GuestCommentProfile => ({
  guestName: "",
  guestEmail: "",
  guestWebsite: "",
});

export function loadGuestProfile(storage?: Storage | null): GuestCommentProfile {
  const store = getStorage(storage);
  const parsed = store ? readStorageJson(store, COMMENT_GUEST_PROFILE_KEY) : null;
  if (!parsed || typeof parsed !== "object") return emptyProfile();
  const rec = parsed as Partial<Record<keyof GuestCommentProfile, unknown>>;
  return {
    guestName: typeof rec.guestName === "string" ? rec.guestName : "",
    guestEmail: typeof rec.guestEmail === "string" ? rec.guestEmail : "",
    guestWebsite: typeof rec.guestWebsite === "string" ? rec.guestWebsite : "",
  };
}

export function saveGuestProfile(
  profile: Partial<GuestCommentProfile>,
  storage?: Storage | null,
): void {
  const store = getStorage(storage);
  if (!store) return;
  const normalized: GuestCommentProfile = {
    guestName: (profile.guestName ?? "").trim(),
    guestEmail: (profile.guestEmail ?? "").trim(),
    guestWebsite: (profile.guestWebsite ?? "").trim(),
  };
  const hasAny = normalized.guestName || normalized.guestEmail || normalized.guestWebsite;
  writeStorageJson(store, COMMENT_GUEST_PROFILE_KEY, hasAny ? normalized : null);
}
