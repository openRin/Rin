<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-sdk";
import { RinBadge, RinButton, RinColumn } from "@openrin/ui";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import { ref } from "vue";
import type { DbMigrationTableProgress } from "./types.ts";

defineProps<{
  tables: readonly DbMigrationTableProgress[];
}>();

const { t } = useAdminI18n();
const expanded = ref(false);
</script>

<template>
  <RinColumn :gap="2">
    <RinButton variant="ghost" size="sm" @click="expanded = !expanded">
      <component :is="expanded ? ChevronDown : ChevronRight" :size="14" />
      <span>{{ t("adminDbMigrator.toggleTables", { count: tables.length }) }}</span>
    </RinButton>

    <div v-if="expanded" class="dbm-table-wrap">
      <table class="dbm-table">
        <thead>
          <tr>
            <th>{{ t("adminDbMigrator.colTable") }}</th>
            <th>{{ t("adminDbMigrator.colKind") }}</th>
            <th class="num">{{ t("adminDbMigrator.colSourceRows") }}</th>
            <th class="num">{{ t("adminDbMigrator.colCopiedRows") }}</th>
            <th class="num">{{ t("adminDbMigrator.colTargetRows") }}</th>
            <th>{{ t("adminDbMigrator.colStatus") }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="tbl in tables" :key="tbl.name">
            <td class="mono">{{ tbl.name }}</td>
            <td>
              <RinBadge variant="neutral" size="sm">
                {{
                  tbl.isVirtualFts ? t("adminDbMigrator.kindFts") : t("adminDbMigrator.kindTable")
                }}
              </RinBadge>
            </td>
            <td class="num">{{ tbl.sourceRows }}</td>
            <td class="num">{{ tbl.copiedRows }}</td>
            <td class="num">{{ tbl.targetRows === null ? "—" : tbl.targetRows }}</td>
            <td>
              <RinBadge
                :variant="
                  tbl.targetRows === null
                    ? 'neutral'
                    : tbl.verified
                      ? 'success'
                      : 'warning'
                "
                size="sm"
              >
                {{
                  tbl.targetRows === null
                    ? t("adminDbMigrator.statusPending")
                    : tbl.verified
                      ? t("adminDbMigrator.statusVerified")
                      : t("adminDbMigrator.statusMismatch")
                }}
              </RinBadge>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </RinColumn>
</template>

<style scoped lang="less">
@import "@openrin/ui/styles/tokens.less";

.dbm-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md);
}

.dbm-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--rin-text-xs);

  th,
  td {
    padding: 8px 10px;
    text-align: left;
    border-bottom: 1px solid var(--rin-border);
  }

  th {
    font-weight: 600;
    color: var(--rin-text-muted);
    background: var(--rin-bg-subtle);
  }

  tr:last-child td {
    border-bottom: none;
  }

  .num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .mono {
    font-family: var(--rin-font-mono);
  }
}
</style>
