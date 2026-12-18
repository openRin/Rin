import { SettingsBadge, SettingsCard, SettingsCardBody, SettingsCardHeader, Spinner } from "@rin/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Helmet } from "react-helmet";
import { useTranslation } from "react-i18next";
import type { ImageScanResponse, ScannedImage } from "../api/client";
import { client } from "../app/runtime";
import { Button } from "../components/button";
import { useAlert, useConfirm } from "../components/dialog";
import { useApiResource } from "../hooks/use-api-resource";
import { useSiteConfig } from "../hooks/useSiteConfig";

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function referenceText(
  translate: (key: string) => string,
  type: string,
  label?: string,
  id?: number | string,
): string {
  const typeLabel = translate(`images_admin.reference_types.${type}`);
  const detail = label ?? (id !== undefined ? String(id) : "");
  return detail ? `${typeLabel} · ${detail}` : typeLabel;
}

export function ImagesPage() {
  const { t } = useTranslation();
  const siteConfig = useSiteConfig();
  const { showAlert, AlertUI } = useAlert();
  const { showConfirm, ConfirmUI } = useConfirm();

  const loadScan = useCallback(() => client.images.scan(), []);
  const { data, loading, error, reload } = useApiResource<ImageScanResponse>(loadScan);

  const [filter, setFilter] = useState<"all" | "unreferenced">("all");
  const [selected, setSelected] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const images = useMemo<ScannedImage[]>(() => (Array.isArray(data?.images) ? data.images : []), [data]);
  const complete = data?.complete ?? false;
  const warnings = useMemo<string[]>(() => (Array.isArray(data?.warnings) ? data.warnings : []), [data]);

  const unreferenced = useMemo(() => images.filter((image) => image.references.length === 0), [images]);
  const referencedCount = images.length - unreferenced.length;

  const visibleImages = useMemo(
    () => (filter === "unreferenced" ? unreferenced : images),
    [filter, images, unreferenced],
  );

  const visibleUnreferencedKeys = useMemo(
    () => visibleImages.filter((image) => image.references.length === 0).map((image) => image.key),
    [visibleImages],
  );

  // Prune selection after every reload so removed objects cannot stay selected.
  useEffect(() => {
    if (!data) return;
    const existing = new Set(images.map((image) => image.key));
    setSelected((previous) => previous.filter((key) => existing.has(key)));
  }, [data, images]);

  const selectedImages = useMemo(
    () => images.filter((image) => selected.includes(image.key)),
    [images, selected],
  );
  const selectedSize = selectedImages.reduce((total, image) => total + (image.size || 0), 0);

  const toggleSelected = (key: string) => {
    setSelected((previous) =>
      previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key],
    );
  };

  const selectAll = () => {
    setSelected((previous) => Array.from(new Set([...previous, ...visibleUnreferencedKeys])));
  };

  const clearSelection = () => {
    setSelected([]);
  };

  const exportManifest = async () => {
    setExporting(true);
    try {
      const { data: csv, error } = await client.images.manifest();
      if (error) {
        showAlert(error.value);
        return;
      }
      const blob = new Blob([csv ?? ""], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "rin-images-manifest.csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  };

  const deleteSelected = () => {
    const keys = selected.slice();
    if (keys.length === 0) return;
    showConfirm(
      t("images_admin.delete_confirm_title"),
      t("images_admin.delete_confirm_message", {
        count: keys.length,
        size: formatSize(selectedSize),
      }),
      async () => {
        setDeleting(true);
        try {
          const DELETED_BATCH_SIZE = 500;
          let deletedCount = 0;
          let skippedCount = 0;
          let failedCount = 0;
          let firstError: string | null = null;
          for (let index = 0; index < keys.length; index += DELETED_BATCH_SIZE) {
            const batch = keys.slice(index, index + DELETED_BATCH_SIZE);
            const { data: result, error } = await client.images.delete(batch);
            if (error) {
              firstError = error.value;
              break;
            }
            deletedCount += result?.deleted?.length ?? 0;
            skippedCount += result?.skipped?.length ?? 0;
            failedCount += result?.failed?.length ?? 0;
          }
          if (firstError !== null) {
            showAlert(firstError);
            void reload();
            return;
          }
          if (skippedCount > 0 || failedCount > 0) {
            showAlert(
              t("images_admin.delete_partial", {
                deleted: deletedCount,
                skipped: skippedCount,
                failed: failedCount,
              }),
            );
          } else {
            showAlert(t("images_admin.delete_success", { count: deletedCount }));
          }
          setSelected([]);
          void reload();
        } finally {
          setDeleting(false);
        }
      },
    );
  };

  return (
    <div className="flex w-full flex-col gap-4">
      <Helmet>
        <title>{`${t("images_admin.title")} - ${siteConfig.name}`}</title>
      </Helmet>

      <AlertUI />
      <ConfirmUI />

      <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-4">
        <SettingsCard tone="default">
          <SettingsCardHeader
            title={String(images.length)}
            description={t("images_admin.summary.total")}
          />
        </SettingsCard>
        <SettingsCard tone="warning">
          <SettingsCardHeader
            title={String(unreferenced.length)}
            description={t("images_admin.summary.unreferenced")}
          />
        </SettingsCard>
        <SettingsCard tone="success">
          <SettingsCardHeader
            title={String(referencedCount)}
            description={t("images_admin.summary.referenced")}
          />
        </SettingsCard>
        <SettingsCard tone="default">
          <SettingsCardHeader
            title={data?.scannedAt ? new Date(data.scannedAt).toLocaleString() : "-"}
            description={t("images_admin.last_scanned")}
          />
        </SettingsCard>
      </div>

      <SettingsCard tone="warning">
        <SettingsCardHeader
          title={t("images_admin.warning_notice")}
          description={t("images_admin.warning_notice_description")}
        />
      </SettingsCard>

      {!complete ? (
        <SettingsCard tone="danger">
          <SettingsCardHeader
            title={t("images_admin.scan_incomplete")}
            description={warnings.length > 0 ? warnings.join("; ") : t("images_admin.scan_incomplete_description")}
          />
        </SettingsCard>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          title={t("images_admin.filter.all")}
          secondary={filter !== "all"}
          onClick={() => setFilter("all")}
        />
        <Button
          title={t("images_admin.filter.unreferenced")}
          secondary={filter !== "unreferenced"}
          onClick={() => setFilter("unreferenced")}
        />
        <Button title={t("images_admin.select_all")} onClick={selectAll} />
        <Button title={t("images_admin.clear_selection")} onClick={clearSelection} />
        <Button
          title={exporting ? t("images_admin.exporting") : t("images_admin.export_manifest")}
          disabled={exporting}
          onClick={() => void exportManifest()}
        />
        <Button
          title={t("images_admin.delete_selected", { count: selected.length })}
          disabled={selected.length === 0 || !complete || deleting}
          onClick={deleteSelected}
        />
      </div>

      {loading ? (
        <div className="flex items-center gap-3 py-8 text-sm text-neutral-500 dark:text-neutral-400">
          <Spinner label={t("images_admin.loading")} />
          <span>{t("images_admin.loading")}</span>
        </div>
      ) : null}

      {error ? (
        <SettingsCard tone="danger">
          <SettingsCardHeader title={t("images_admin.load_failed")} description={error} />
        </SettingsCard>
      ) : null}

      {!loading && !error && images.length === 0 ? (
        <SettingsCard>
          <SettingsCardHeader
            title={t("images_admin.empty_title")}
            description={t("images_admin.empty_description")}
          />
        </SettingsCard>
      ) : null}

      {!loading && !error && images.length > 0 && visibleImages.length === 0 ? (
        <SettingsCard>
          <SettingsCardHeader
            title={t("images_admin.no_unreferenced")}
            description={t("images_admin.empty_description")}
          />
        </SettingsCard>
      ) : null}

      {!loading && !error && visibleImages.length > 0 ? (
        <div className="space-y-4">
          {visibleImages.map((image) => {
            const isUnreferenced = image.references.length === 0;
            const isSelected = selected.includes(image.key);
            return (
              <SettingsCard key={image.key} tone={isUnreferenced ? "warning" : "success"}>
                <SettingsCardHeader
                  title={image.name}
                  description={`${t("images_admin.size")}: ${formatSize(image.size)}`}
                  badge={
                    <SettingsBadge tone={isUnreferenced ? "warning" : "success"}>
                      {isUnreferenced ? t("images_admin.unreferenced") : t("images_admin.referenced")}
                    </SettingsBadge>
                  }
                />
                <SettingsCardBody>
                  <div className="flex flex-col gap-3 sm:flex-row">
                    <img
                      src={image.url}
                      alt={image.name}
                      loading="lazy"
                      className="h-16 w-16 rounded-lg object-cover"
                    />
                    <div className="min-w-0 flex-1 space-y-2 text-sm text-neutral-600 dark:text-neutral-300">
                      <p>
                        {t("images_admin.uploaded_at")}:{" "}
                        {image.uploadedAt ? new Date(image.uploadedAt).toLocaleString() : "-"}
                      </p>
                      <p>
                        {t("images_admin.references")}:{" "}
                        {isUnreferenced
                          ? t("images_admin.unreferenced")
                          : image.references
                              .map((reference) =>
                                referenceText(t, reference.type, reference.label, reference.id),
                              )
                              .join(", ")}
                      </p>
                      {isUnreferenced ? (
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelected(image.key)}
                          />
                          <span>{t("images_admin.select")}</span>
                        </label>
                      ) : null}
                    </div>
                  </div>
                </SettingsCardBody>
              </SettingsCard>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
