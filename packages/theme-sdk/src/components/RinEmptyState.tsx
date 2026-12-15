import type { SsrNode } from "../types.ts";

interface Props {
  title: string;
  description?: string;
  action?: SsrNode;
}

export function RinEmptyState({ title, description, action }: Props) {
  return (
    <div class="flex flex-col items-center justify-center rounded-[var(--rin-radius-lg)] border border-dashed border-[var(--rin-border)] px-6 py-12 text-center">
      <h3 class="text-sm font-medium text-[var(--rin-text)]">{title}</h3>
      {description ? (
        <p class="mt-1.5 max-w-md text-xs text-[var(--rin-text-muted)]">{description}</p>
      ) : null}
      {action != null && typeof action !== "boolean" ? <div class="mt-4">{action}</div> : null}
    </div>
  );
}
