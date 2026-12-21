<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import type { CategoryDTO } from "@openrin/blog-core/contracts";
import {
  RinButton,
  RinCard,
  RinColumn,
  RinDropdownMenu,
  type RinDropdownMenuItem,
  RinRow,
} from "@openrin/ui";
import { CornerDownRight, ExternalLink, Folder, Pencil, Plus, Trash2 } from "lucide-vue-next";
import { computed } from "vue";

const props = defineProps<{
  category: CategoryDTO;
  depth: number;
}>();

const emit = defineEmits<{
  edit: [category: CategoryDTO];
  addChild: [parentId: number];
  delete: [category: CategoryDTO];
}>();

const { t } = useAdminI18n();

const rowStyle = computed(() =>
  props.depth > 0 ? { "--cat-depth": String(Math.min(props.depth, 6)) } : undefined,
);

const menuItems = computed<RinDropdownMenuItem[]>(() => [
  {
    id: "add-child",
    label: t("adminCategories.addChildButton"),
    icon: Plus,
    onSelect: () => emit("addChild", props.category.id),
  },
  {
    id: "open-public",
    label: t("adminCategories.openPublic"),
    icon: ExternalLink,
    onSelect: () => {
      window.open(`/categories/${encodeURIComponent(props.category.slug)}`, "_blank", "noopener");
    },
  },
  {
    id: "delete",
    label: t("common.delete"),
    icon: Trash2,
    tone: "danger",
    separatorBefore: true,
    onSelect: () => emit("delete", props.category),
  },
]);
</script>

<template>
  <div class="rin-category-row" :style="rowStyle">
    <RinCard variant="elevated" padding="sm" class="rin-category-card">
      <RinRow :gap="3" align="center" justify="between" wrap class="rin-category-row-inner">
        <RinRow :gap="2" align="center" class="rin-category-main">
          <CornerDownRight
            v-if="props.depth > 0"
            :size="14"
            class="rin-category-branch-icon"
          />
          <Folder :size="16" class="rin-category-folder-icon" />
          <RinColumn :gap="1" class="rin-category-text">
            <RinRow :gap="2" align="center" wrap>
              <span class="rin-category-name">{{ props.category.name }}</span>
              <code class="rin-category-slug">/{{ props.category.slug }}</code>
              <span v-if="props.category.sortOrder !== 0" class="rin-category-order">
                #{{ props.category.sortOrder }}
              </span>
            </RinRow>
            <span v-if="props.category.description" class="rin-category-desc">
              {{ props.category.description }}
            </span>
          </RinColumn>
        </RinRow>

        <RinRow :gap="2" align="center" class="rin-category-actions">
          <span class="rin-text" data-size="xs" data-tone="muted" style="font-variant-numeric: tabular-nums; white-space: nowrap;">
            {{ t("adminCategories.postCount", { count: props.category.postCount }) }}
          </span>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            :title="t('adminCategories.addChildButton')"
            :aria-label="t('adminCategories.addChildButton')"
            @click="emit('addChild', props.category.id)"
          >
            <Plus :size="14" />
          </RinButton>
          <RinButton
            type="button"
            variant="ghost"
            size="sm"
            :title="t('common.edit')"
            :aria-label="t('common.edit')"
            @click="emit('edit', props.category)"
          >
            <Pencil :size="14" />
          </RinButton>
          <RinDropdownMenu :items="menuItems" :aria-label="t('common.moreActions')" />
        </RinRow>
      </RinRow>
    </RinCard>
  </div>
</template>

<style scoped lang="less">
.rin-category-row {
  min-width: 0;
  padding-left: calc(var(--cat-depth, 0) * 0.875rem);

  @media (min-width: 640px) {
    padding-left: calc(var(--cat-depth, 0) * 1.5rem);
  }
}

.rin-category-card {
  transition: border-color var(--rin-motion-fast);

  &:hover {
    border-color: var(--rin-accent);
  }
}

.rin-category-row-inner {
  min-width: 0;
}

.rin-category-main {
  min-width: 0;
  flex: 1 1 12rem;
}

.rin-category-branch-icon {
  color: var(--rin-text-muted);
  opacity: 0.65;
  flex-shrink: 0;
}

.rin-category-folder-icon {
  color: var(--rin-accent, var(--rin-primary));
  flex-shrink: 0;
}

.rin-category-text {
  min-width: 0;
  flex: 1 1 auto;
}

.rin-category-name {
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--rin-text);
  overflow-wrap: anywhere;
}

.rin-category-slug {
  font-size: 0.75rem;
  color: var(--rin-text-muted);
  background: var(--rin-surface-muted);
  padding: 0.1rem 0.45rem;
  border-radius: 0.375rem;
}

.rin-category-order {
  font-size: 0.75rem;
  color: var(--rin-text-muted);
  font-variant-numeric: tabular-nums;
}

.rin-category-desc {
  font-size: 0.8125rem;
  color: var(--rin-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rin-category-actions {
  flex-shrink: 0;
}
</style>
