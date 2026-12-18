<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinColumn, RinRow } from "@openrin/ui";
import { ChevronDown, ChevronRight } from "lucide-vue-next";
import { ref } from "vue";
import type { DbMigrationTableProgress } from "../server/types.ts";

defineProps<{
  tables: readonly DbMigrationTableProgress[];
}>();

const { t } = useAdminI18n();
const expanded = ref(false);
</script>

<template>
  <RinColumn :gap="2">
    <RinRow align="center">
      <RinButton type="button" variant="ghost" size="sm" @click="expanded = !expanded">
        <component :is="expanded ? ChevronDown : ChevronRight" :size="14" />
        <span>{{ t("adminDbMigrator.toggleTables", { count: tables.length }) }}</span>
      </RinButton>
    </RinRow>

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
              <RinBadge tone="muted">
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
                :tone="
                  tbl.targetRows === null
                    ? 'muted'
                    : tbl.verified
                      ? 'success'
                      : 'warning'
                "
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
  font-size: 0.75rem;

  th,
  td {
    padding: 0.5rem 0.625rem;
    text-align: left;
    border-bottom: 1px solid var(--rin-border);
  }

  th {
    font-weight: 600;
    color: var(--rin-text-muted);
    background: var(--rin-surface-muted);
  }

  tbody tr:hover td {
    background: var(--rin-surface-muted);
  }

  tr:last-child td {
    border-bottom: none;
  }

  .num {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
}
</style>