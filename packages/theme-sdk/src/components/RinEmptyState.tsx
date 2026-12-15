/** @jsxImportSource @openrin/theme-sdk */
import { FileText } from "lucide";
import type { SsrNode } from "../types.ts";
import { Icon } from "./Icon.tsx";
import { Column, Text } from "./primitives.tsx";

interface Props {
  title: string;
  description?: string;
  action?: SsrNode;
}

export function RinEmptyState({ title, description, action }: Props) {
  return (
    <Column gap={0} align="center" justify="center" class="rin-empty-state" data-rin-empty-state="">
      <span class="rin-empty-icon" data-rin-empty-icon="" aria-hidden="true">
        <Icon icon={FileText} size={18} strokeWidth={1.75} />
      </span>
      <Text as="h3" size="sm" weight="medium" class="rin-empty-title">
        {title}
      </Text>
      {description ? (
        <Text as="p" size="xs" tone="muted" class="rin-empty-desc">
          {description}
        </Text>
      ) : null}
      {action != null && typeof action !== "boolean" ? (
        <div class="rin-empty-action">{action}</div>
      ) : null}
    </Column>
  );
}
