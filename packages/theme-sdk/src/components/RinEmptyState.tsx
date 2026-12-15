import type { SsrNode } from "../types.ts";

interface Props {
  title: string;
  description?: string;
  action?: SsrNode;
}

export function RinEmptyState({ title, description, action }: Props) {
  return (
    <div
      data-rin-empty-state=""
      class="flex flex-col items-center justify-center rounded-[var(--rin-radius-lg)] border border-dashed border-[var(--rin-border)] bg-[var(--rin-surface)]/40 px-6 py-14 text-center"
    >
      <div
        data-rin-empty-icon=""
        class="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--rin-surface-muted)] text-[var(--rin-text-muted)]"
        aria-hidden="true"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M4 13.5V4a2 2 0 0 1 2-2h8.5L20 7.5V20a2 2 0 0 1-2 2h-5.5" />
          <polyline points="14 2 14 8 20 8" />
          <path d="M3 17h6" />
        </svg>
      </div>
      <h3 class="text-sm font-medium text-[var(--rin-text)]">{title}</h3>
      {description ? (
        <p class="mt-1.5 max-w-md text-xs leading-relaxed text-[var(--rin-text-muted)]">
          {description}
        </p>
      ) : null}
      {action != null && typeof action !== "boolean" ? <div class="mt-4">{action}</div> : null}
    </div>
  );
}
