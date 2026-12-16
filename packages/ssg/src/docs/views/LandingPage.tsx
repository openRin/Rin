/** @jsxImportSource @openrin/theme-sdk */
import { Badge, Column, Container, Icon, Row, Surface, Text } from "@openrin/theme-sdk";
import { ArrowRight, Globe, Layers, Plug, Shield, Terminal, Zap } from "lucide";
import { routeToHref } from "../../paths.ts";
import type { DocsLandingConfig, DocsLandingFeature } from "../types.ts";

export interface LandingPageProps {
  base: string;
  landing: DocsLandingConfig;
  footerText?: string;
}

function resolveFeatureIcon(name?: DocsLandingFeature["icon"]) {
  switch (name) {
    case "layers":
      return Layers;
    case "plug":
      return Plug;
    case "terminal":
      return Terminal;
    case "shield":
      return Shield;
    case "globe":
      return Globe;
    default:
      return Zap;
  }
}

export function LandingPage(props: LandingPageProps) {
  const { landing, base } = props;

  return (
    <main class="rin-landing">
      <section class="rin-hero">
        <div class="rin-hero-glow" aria-hidden="true" />
        <Container size="lg">
          <Column gap={6} align="center" class="rin-hero-inner">
            {landing.badge ? <Badge tone="accent">{landing.badge}</Badge> : null}

            <h1 class="rin-hero-title">{landing.title}</h1>
            <p class="rin-hero-tagline">{landing.tagline}</p>

            <Row gap={3} align="center" wrap={true} justify="center" class="rin-hero-actions">
              {landing.actions.map((action) => {
                const href = action.link.startsWith("http")
                  ? action.link
                  : routeToHref(base, action.link, true);
                const isExternal = action.link.startsWith("http");
                const cls =
                  action.variant === "secondary"
                    ? "rin-btn rin-btn-secondary"
                    : "rin-btn rin-btn-primary";
                return (
                  <a
                    href={href}
                    class={cls}
                    target={isExternal ? "_blank" : undefined}
                    rel={isExternal ? "noopener noreferrer" : undefined}
                  >
                    <span>{action.text}</span>
                    {action.variant !== "secondary" ? <Icon icon={ArrowRight} size={15} /> : null}
                  </a>
                );
              })}
            </Row>

            {landing.quickStartCommand ? (
              <div class="rin-hero-terminal" data-rin-copy-snippet="true">
                {landing.quickStartLabel ? (
                  <div class="rin-terminal-label">{landing.quickStartLabel}</div>
                ) : null}
                <pre class="rin-terminal-pre">
                  <code>{landing.quickStartCommand}</code>
                </pre>
              </div>
            ) : null}
          </Column>
        </Container>
      </section>

      <section class="rin-features-section">
        <Container size="lg">
          {landing.featuresTitle ? (
            <h2 class="rin-features-heading">{landing.featuresTitle}</h2>
          ) : null}
          <div class="rin-features-grid">
            {landing.features.map((feat) => (
              <Surface variant="bordered" padding="lg" class="rin-feature-card">
                <Column gap={3}>
                  <div class="rin-feature-icon">
                    <Icon icon={resolveFeatureIcon(feat.icon)} size={18} />
                  </div>
                  <Text as="h3" size="lg" weight="semibold">
                    {feat.title}
                  </Text>
                  <Text size="sm" tone="muted" class="rin-feature-desc">
                    {feat.description}
                  </Text>
                </Column>
              </Surface>
            ))}
          </div>
        </Container>
      </section>

      {props.footerText ? (
        <footer class="rin-docs-footer">
          <Container size="lg">
            <Text size="xs" tone="muted">
              {props.footerText}
            </Text>
          </Container>
        </footer>
      ) : null}
    </main>
  );
}
