import type { TagDTO } from "@openrin/blog-core/contracts";

export interface TagPickerSuggestion {
  slug: string;
  name: string;
  count: number;
}

const TAG_SPLIT_RE = /[,，]/;

export function normalizeTagKey(raw: string): string {
  return raw.trim().toLowerCase();
}

export function parseTagsText(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(TAG_SPLIT_RE)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = normalizeTagKey(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

export function serializeTagsText(tags: readonly string[]): string {
  return tags.join(", ");
}

function buildSelectedKeySet(
  selectedTags: readonly string[],
  availableTags: readonly TagDTO[],
): Set<string> {
  const keys = new Set<string>();
  for (const tag of selectedTags) {
    const key = normalizeTagKey(tag);
    if (key) keys.add(key);
  }
  for (const existing of availableTags) {
    const slugKey = normalizeTagKey(existing.slug);
    const nameKey = normalizeTagKey(existing.name);
    if (keys.has(slugKey) || keys.has(nameKey)) {
      keys.add(slugKey);
      keys.add(nameKey);
    }
  }
  return keys;
}

export function addTagValues(
  selectedTags: readonly string[],
  rawInput: string,
  availableTags: readonly TagDTO[] = [],
): string[] {
  const next = [...selectedTags];
  const existingByKey = new Map<string, TagDTO>();
  for (const tag of availableTags) {
    existingByKey.set(normalizeTagKey(tag.slug), tag);
    existingByKey.set(normalizeTagKey(tag.name), tag);
  }

  const selectedKeys = buildSelectedKeySet(next, availableTags);
  let changed = false;

  for (const part of rawInput.split(TAG_SPLIT_RE)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = normalizeTagKey(trimmed);
    if (selectedKeys.has(key)) continue;

    const matched = existingByKey.get(key);
    const value = matched ? matched.slug : trimmed;
    next.push(value);
    selectedKeys.add(key);
    if (matched) {
      selectedKeys.add(normalizeTagKey(matched.slug));
      selectedKeys.add(normalizeTagKey(matched.name));
    }
    changed = true;
  }

  return changed ? next : [...selectedTags];
}

export function removeTagAt(selectedTags: readonly string[], index: number): string[] {
  if (index < 0 || index >= selectedTags.length) return [...selectedTags];
  return [...selectedTags.slice(0, index), ...selectedTags.slice(index + 1)];
}

export function resolveTagDisplayLabel(value: string, availableTags: readonly TagDTO[]): string {
  const key = normalizeTagKey(value);
  const matched = availableTags.find(
    (tag) => normalizeTagKey(tag.slug) === key || normalizeTagKey(tag.name) === key,
  );
  return matched ? matched.name : value;
}

export function buildTagChips(
  selectedTags: readonly string[],
  availableTags: readonly TagDTO[],
): Array<{ value: string; label: string }> {
  return selectedTags.map((value) => ({
    value,
    label: resolveTagDisplayLabel(value, availableTags),
  }));
}

export function filterTagSuggestions(
  availableTags: readonly TagDTO[],
  selectedTags: readonly string[],
  query: string,
): TagPickerSuggestion[] {
  const selectedKeys = buildSelectedKeySet(selectedTags, availableTags);
  const q = normalizeTagKey(query);

  const prefixMatches: TagPickerSuggestion[] = [];
  const otherMatches: TagPickerSuggestion[] = [];

  for (const tag of availableTags) {
    const slugKey = normalizeTagKey(tag.slug);
    const nameKey = normalizeTagKey(tag.name);
    if (selectedKeys.has(slugKey) || selectedKeys.has(nameKey)) continue;

    const item: TagPickerSuggestion = {
      slug: tag.slug,
      name: tag.name,
      count: Number(tag.count ?? 0),
    };

    if (!q) {
      prefixMatches.push(item);
      continue;
    }

    if (nameKey.startsWith(q) || slugKey.startsWith(q)) {
      prefixMatches.push(item);
    } else if (nameKey.includes(q) || slugKey.includes(q)) {
      otherMatches.push(item);
    }
  }

  return [...prefixMatches, ...otherMatches];
}

export function getCreatableTagValue(
  availableTags: readonly TagDTO[],
  selectedTags: readonly string[],
  query: string,
): string | null {
  const trimmed = query.replace(/[,，]/g, "").trim();
  if (!trimmed) return null;
  const key = normalizeTagKey(trimmed);
  const selectedKeys = buildSelectedKeySet(selectedTags, availableTags);
  if (selectedKeys.has(key)) return null;

  const exactExisting = availableTags.some(
    (tag) => normalizeTagKey(tag.slug) === key || normalizeTagKey(tag.name) === key,
  );
  return exactExisting ? null : trimmed;
}
