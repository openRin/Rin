/** @jsxImportSource @openrin/theme-sdk */
import { Icon, Text } from "@openrin/theme-sdk";
import { Monitor, Moon, Sun } from "lucide";

export interface FooterProps {
  footerText?: string;
  isZh: boolean;
}

export function Footer(props: FooterProps) {
  return (
    <footer class="rin-docs-footer rin-classic-show">
      {props.footerText ? (
        <Text size="sm" tone="muted">
          {props.footerText}
        </Text>
      ) : null}

      <fieldset class="rin-mode-switch" aria-label={props.isZh ? "外观模式" : "Appearance"}>
        <button
          type="button"
          data-rin-mode="light"
          aria-pressed="false"
          aria-label={props.isZh ? "浅色模式" : "Light mode"}
          title={props.isZh ? "浅色模式" : "Light mode"}
        >
          <Icon icon={Sun} size={15} />
        </button>
        <button
          type="button"
          data-rin-mode="auto"
          aria-pressed="true"
          aria-label={props.isZh ? "跟随系统" : "System"}
          title={props.isZh ? "跟随系统" : "System"}
        >
          <Icon icon={Monitor} size={15} />
        </button>
        <button
          type="button"
          data-rin-mode="dark"
          aria-pressed="false"
          aria-label={props.isZh ? "深色模式" : "Dark mode"}
          title={props.isZh ? "深色模式" : "Dark mode"}
        >
          <Icon icon={Moon} size={15} />
        </button>
      </fieldset>
    </footer>
  );
}
