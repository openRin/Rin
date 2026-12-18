<script setup lang="ts">
import "./entry-tag-picker.less";
import { useAdminI18n } from "@openrin/admin-runtime";
import type { TagDTO } from "@openrin/blog-core/contracts";
import { useDismissableLayer, useFloatingPosition } from "@openrin/ui";
import { Plus, Tag, X } from "lucide-vue-next";
import { computed, onMounted, ref, useId, watch } from "vue";
import { entriesApi } from "./api.ts";
import {
  addTagValues,
  buildTagChips,
  filterTagSuggestions,
  getCreatableTagValue,
  parseTagsText,
  removeTagAt,
  serializeTagsText,
} from "./entry-tag-helpers.ts";

const props = defineProps<{
  id?: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}>();

const tagsText = defineModel<string>({ default: "" });
const { t } = useAdminI18n();
const autoId = useId();
const inputId = computed(() => props.id ?? autoId);

const availableTags = ref<TagDTO[]>([]);
const query = ref("");
const dropdownOpen = ref(false);
const activeIndex = ref(0);
const controlRef = ref<HTMLDivElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
const menuRef = ref<HTMLDivElement | null>(null);

const selectedTags = computed(() => parseTagsText(tagsText.value));
const displayChips = computed(() => buildTagChips(selectedTags.value, availableTags.value));
const suggestions = computed(() =>
  filterTagSuggestions(availableTags.value, selectedTags.value, query.value),
);
const creatableTag = computed(() =>
  getCreatableTagValue(availableTags.value, selectedTags.value, query.value),
);
const optionCount = computed(() => suggestions.value.length + (creatableTag.value ? 1 : 0));
const hasDropdownContent = computed(() => optionCount.value > 0 || !query.value.trim());

const { coords, updatePosition } = useFloatingPosition({
  open: dropdownOpen,
  triggerRef: controlRef,
  contentRef: menuRef,
  align: "start",
  sideOffset: 6,
  minWidth: 200,
  matchTriggerWidth: true,
  estimatedHeight: () => Math.min(Math.max(optionCount.value, 1) * 34 + 12, 240),
});

const menuStyle = computed(() => ({
  top: `${coords.value.top}px`,
  left: `${coords.value.left}px`,
  minWidth: `${coords.value.minWidth}px`,
  width: `${coords.value.minWidth}px`,
}));

watch([suggestions, creatableTag, selectedTags], () => {
  if (optionCount.value === 0) activeIndex.value = -1;
  else if (activeIndex.value < 0 || activeIndex.value >= optionCount.value) activeIndex.value = 0;
  if (dropdownOpen.value) void updatePosition();
});

async function loadTags() {
  try {
    availableTags.value = (await entriesApi.listPublicTags()).items ?? [];
  } catch {
    availableTags.value = [];
  }
}

onMounted(() => void loadTags());

function commitRawValue(raw: string, refocus = false) {
  tagsText.value = serializeTagsText(addTagValues(selectedTags.value, raw, availableTags.value));
  query.value = "";
  if (refocus) inputRef.value?.focus();
}

function removeChip(index: number) {
  tagsText.value = serializeTagsText(removeTagAt(selectedTags.value, index));
  inputRef.value?.focus();
}

function handleInput(event: Event) {
  const val = (event.target as HTMLInputElement).value;
  if (/[,，]/.test(val)) {
    commitRawValue(val);
    dropdownOpen.value = true;
    return;
  }
  query.value = val;
  dropdownOpen.value = true;
  activeIndex.value = 0;
}

function handleFocus() {
  if (props.disabled) return;
  dropdownOpen.value = true;
  if (availableTags.value.length === 0) void loadTags();
}

function closeAndCommit() {
  if (query.value.trim()) commitRawValue(query.value);
  dropdownOpen.value = false;
}

function handleBlur(event: FocusEvent) {
  const next = event.relatedTarget as Node | null;
  if (!next || (!controlRef.value?.contains(next) && !menuRef.value?.contains(next))) {
    closeAndCommit();
  }
}

function moveActive(delta: number) {
  dropdownOpen.value = true;
  if (optionCount.value <= 0) return;
  activeIndex.value = (activeIndex.value + delta + optionCount.value) % optionCount.value;
  const activeEl = menuRef.value?.children[activeIndex.value] as HTMLElement | undefined;
  activeEl?.scrollIntoView({ block: "nearest" });
}

function handleKeydown(event: KeyboardEvent) {
  if (props.disabled || event.isComposing) return;
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    moveActive(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Enter" || event.key === "," || event.key === "，") {
    event.preventDefault();
    if (event.key === "Enter" && dropdownOpen.value && activeIndex.value >= 0) {
      const matched = suggestions.value[activeIndex.value];
      if (matched) return commitRawValue(matched.slug, true);
      if (creatableTag.value) return commitRawValue(creatableTag.value, true);
    }
    if (query.value.trim()) commitRawValue(query.value);
  } else if (event.key === "Backspace" && !query.value && selectedTags.value.length > 0) {
    event.preventDefault();
    tagsText.value = serializeTagsText(
      removeTagAt(selectedTags.value, selectedTags.value.length - 1),
    );
  } else if (event.key === "Escape" && dropdownOpen.value) {
    event.preventDefault();
    event.stopPropagation();
    dropdownOpen.value = false;
  }
}

useDismissableLayer({
  open: dropdownOpen,
  refs: [controlRef, menuRef],
  onDismiss: closeAndCommit,
  closeOnEscape: false,
});
</script>

<template>
  <div class="rin-field">
    <label v-if="props.label" :for="inputId" class="rin-field-label">{{ props.label }}</label>
    <div
      ref="controlRef"
      class="entry-tag-picker-control"
      :data-open="dropdownOpen ? 'true' : undefined"
      :data-disabled="props.disabled ? 'true' : undefined"
      @click="!props.disabled && (inputRef?.focus(), (dropdownOpen = true))"
    >
      <span v-for="(chip, index) in displayChips" :key="chip.value" class="entry-tag-chip">
        <span class="entry-tag-chip-label">{{ chip.label }}</span>
        <button
          type="button"
          class="entry-tag-chip-remove"
          :disabled="props.disabled"
          :aria-label="t('adminEditor.tagRemove', { tag: chip.label })"
          @click.stop="removeChip(index)"
        >
          <X :size="12" />
        </button>
      </span>
      <input
        :id="inputId"
        ref="inputRef"
        type="text"
        role="combobox"
        autocomplete="off"
        aria-autocomplete="list"
        :aria-expanded="dropdownOpen ? 'true' : 'false'"
        :value="query"
        :disabled="props.disabled"
        :placeholder="selectedTags.length === 0 ? (props.placeholder ?? t('adminEditor.tagsPlaceholder')) : t('adminEditor.tagsAddMorePlaceholder')"
        class="entry-tag-picker-input"
        @input="handleInput"
        @focus="handleFocus"
        @blur="handleBlur"
        @keydown="handleKeydown"
      />
    </div>

    <Teleport to="body">
      <div
        v-if="dropdownOpen && hasDropdownContent"
        ref="menuRef"
        role="listbox"
        :style="menuStyle"
        class="rin-select-menu"
      >
        <button
          v-for="(item, idx) in suggestions"
          :key="item.slug"
          type="button"
          role="option"
          :aria-selected="activeIndex === idx ? 'true' : 'false'"
          class="rin-select-option entry-tag-picker-option"
          data-size="sm"
          :data-active="activeIndex === idx ? 'true' : undefined"
          @mousedown.prevent="commitRawValue(item.slug, true)"
          @mouseenter="activeIndex = idx"
        >
          <span class="entry-tag-option-main">
            <Tag :size="13" class="entry-tag-option-icon" />
            <span class="rin-text" data-truncate="true">{{ item.name }}</span>
          </span>
          <span class="entry-tag-option-count">{{ item.count }}</span>
        </button>
        <button
          v-if="creatableTag"
          type="button"
          role="option"
          :aria-selected="activeIndex === suggestions.length ? 'true' : 'false'"
          class="rin-select-option entry-tag-picker-option entry-tag-picker-create"
          data-size="sm"
          :data-active="activeIndex === suggestions.length ? 'true' : undefined"
          @mousedown.prevent="commitRawValue(creatableTag, true)"
          @mouseenter="activeIndex = suggestions.length"
        >
          <span class="entry-tag-option-main">
            <Plus :size="13" class="entry-tag-option-icon" />
            <span class="rin-text" data-truncate="true">{{ t("adminEditor.tagCreate", { tag: creatableTag }) }}</span>
          </span>
        </button>
        <div v-if="optionCount === 0" class="entry-tag-picker-empty">
          {{ t("adminEditor.tagsEmptyHint") }}
        </div>
      </div>
    </Teleport>
  </div>
</template>
