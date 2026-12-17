import { coreApi } from "@openrin/admin-runtime";
import { confirmDialog, toast } from "@openrin/ui";
import type { ComputedRef } from "vue";
import type { ExtendedActionSpec } from "./resource-helpers.ts";

export function createResourceMutations(deps: {
  pluginId: ComputedRef<string>;
  resourceId: ComputedRef<string>;
  t: (key: string, params?: Record<string, string | number>) => string;
  rowKey: (row: Record<string, unknown>) => string;
  rowDisplayName: (row: Record<string, unknown>) => string;
  resolveActionLabel: (act: ExtendedActionSpec) => string;
  resolveActionConfirm: (act: ExtendedActionSpec) => string;
  loadAll: () => Promise<void>;
}) {
  async function deleteRow(row: Record<string, unknown>) {
    const id = deps.rowKey(row);
    const ok = await confirmDialog({
      title: deps.t("adminResource.deleteButton"),
      description: deps.t("adminResource.deleteConfirm", { name: deps.rowDisplayName(row) }),
      confirmLabel: deps.t("common.delete"),
      cancelLabel: deps.t("common.cancel"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await coreApi.deleteAdminResource(deps.pluginId.value, deps.resourceId.value, id);
      await deps.loadAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : deps.t("common.error"));
    }
  }

  async function runAction(act: ExtendedActionSpec, ids: string[]) {
    if (ids.length === 0) return;
    const actionLabel = deps.resolveActionLabel(act);
    const confirmMsg = deps.resolveActionConfirm(act);
    if (confirmMsg || act.tone === "danger") {
      const ok = await confirmDialog({
        title: actionLabel,
        description: confirmMsg || `${actionLabel} (${ids.length})`,
        confirmLabel: deps.t("common.confirm"),
        cancelLabel: deps.t("common.cancel"),
        tone: act.tone === "danger" ? "danger" : "default",
      });
      if (!ok) return;
    }
    try {
      const res = await coreApi.runAdminResourceAction(
        deps.pluginId.value,
        deps.resourceId.value,
        act.id,
        ids,
      );
      await deps.loadAll();
      if (res?.message) toast.success(res.message);
      else if (typeof res?.updated === "number") toast.success(deps.t("common.save"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : deps.t("common.error"));
    }
  }

  return { deleteRow, runAction };
}
