export const COMMENT_GUEST_PROFILE_KEY = "rin-comment-guest-profile";

export interface GuestCommentProfile {
  guestName: string;
  guestEmail: string;
  guestWebsite: string;
}

const EMPTY_GUEST_PROFILE: GuestCommentProfile = {
  guestName: "",
  guestEmail: "",
  guestWebsite: "",
};

function getStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadGuestProfile(storage?: Storage | null): GuestCommentProfile {
  const store = getStorage(storage);
  if (!store) return { ...EMPTY_GUEST_PROFILE };
  try {
    const raw = store.getItem(COMMENT_GUEST_PROFILE_KEY);
    if (!raw) return { ...EMPTY_GUEST_PROFILE };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return { ...EMPTY_GUEST_PROFILE };
    }
    const record = parsed as Partial<Record<keyof GuestCommentProfile, unknown>>;
    return {
      guestName: typeof record.guestName === "string" ? record.guestName : "",
      guestEmail: typeof record.guestEmail === "string" ? record.guestEmail : "",
      guestWebsite: typeof record.guestWebsite === "string" ? record.guestWebsite : "",
    };
  } catch {
    return { ...EMPTY_GUEST_PROFILE };
  }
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
  try {
    if (!normalized.guestName && !normalized.guestEmail && !normalized.guestWebsite) {
      store.removeItem(COMMENT_GUEST_PROFILE_KEY);
    } else {
      store.setItem(COMMENT_GUEST_PROFILE_KEY, JSON.stringify(normalized));
    }
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}
