/** @jsxImportSource @openrin/theme-sdk */
import { Column, Icon, Text } from "@openrin/theme-sdk";
import { ArrowLeft } from "lucide";

export interface NotFoundPageProps {
  homeHref: string;
  isZh: boolean;
}

export function NotFoundPage(props: NotFoundPageProps) {
  return (
    <main class="rin-not-found rin-classic-show">
      <div class="rin-not-found-card">
        <Column gap={4} align="center">
          <span class="rin-not-found-code">404</span>
          <Text as="h1" size="2xl" weight="bold">
            {props.isZh ? "页面未找到" : "Page Not Found"}
          </Text>
          <Text size="sm" tone="muted">
            {props.isZh
              ? "你访问的文档页面可能已被移动或不存在。"
              : "The documentation page you requested could not be found."}
          </Text>
          <a href={props.homeHref} class="rin-btn rin-btn-primary">
            <Icon icon={ArrowLeft} size={15} />
            <span>{props.isZh ? "返回首页" : "Back to Home"}</span>
          </a>
        </Column>
      </div>
    </main>
  );
}
