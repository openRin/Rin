/** @jsxImportSource @openrin/theme-sdk */
import { Column, Container, Icon, Row } from "@openrin/theme-sdk";
import { ArrowRight, Cloud, ExternalLink } from "lucide";
import { routeToHref, withBase } from "../../paths.ts";
import type { DocsLandingConfig } from "../types.ts";
import { Footer } from "./Footer.tsx";

export interface LandingPageProps {
  base: string;
  logoHref?: string;
  landing: DocsLandingConfig;
  footerText?: string;
  isZh: boolean;
}

export function LandingPage(props: LandingPageProps) {
  const { landing, base } = props;
  const lightSrc = landing.showcase ? withBase(base, landing.showcase.lightImage) : "";
  const darkSrc = landing.showcase?.darkImage ? withBase(base, landing.showcase.darkImage) : "";

  const showcaseInner = landing.showcase ? (
    <div class="rin-showcase-frame">
      {landing.showcase.caption ? (
        <div class="rin-showcase-bar">
          <span class="rin-showcase-caption">{landing.showcase.caption}</span>
          {landing.showcase.href ? <Icon icon={ExternalLink} size={13} /> : null}
        </div>
      ) : null}
      <img
        src={lightSrc}
        alt={landing.showcase.alt}
        class={darkSrc ? "rin-showcase-img is-light" : "rin-showcase-img"}
      />
      {darkSrc ? (
        <img src={darkSrc} alt={landing.showcase.alt} class="rin-showcase-img is-dark" />
      ) : null}
    </div>
  ) : null;

  return (
    <main class="rin-landing rin-classic-show">
      <section class="rin-hero">
        <Container size="md">
          <Column gap={5} align="center" class="rin-hero-inner">
            {props.logoHref ? (
              <img src={props.logoHref} alt={landing.title} class="rin-hero-mark" />
            ) : null}

            {landing.badge ? <span class="rin-hero-badge">{landing.badge}</span> : null}

            <h1 class="rin-hero-title">{landing.title}</h1>
            <p class="rin-hero-tagline">{landing.tagline}</p>

            <Row gap={3} align="center" wrap={true} justify="center" class="rin-hero-actions">
              {landing.deployCard ? (
                <a
                  href={landing.deployCard.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="rin-btn rin-btn-primary"
                >
                  <Icon icon={Cloud} size={16} />
                  <span>{landing.deployCard.buttonText ?? landing.deployCard.label}</span>
                </a>
              ) : null}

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
                    {isExternal ? (
                      <Icon icon={ExternalLink} size={14} />
                    ) : action.variant !== "secondary" ? (
                      <Icon icon={ArrowRight} size={15} />
                    ) : null}
                  </a>
                );
              })}
            </Row>
          </Column>
        </Container>
      </section>

      {showcaseInner ? (
        <section class="rin-showcase-section">
          {landing.showcase?.href ? (
            <a
              href={landing.showcase.href}
              target="_blank"
              rel="noopener noreferrer"
              class="rin-showcase-link"
            >
              {showcaseInner}
            </a>
          ) : (
            showcaseInner
          )}
        </section>
      ) : null}

      {landing.features.length > 0 ? (
        <section class="rin-features-section">
          <div class="rin-feature-strip">
            {landing.features.map((feat) => (
              <div class="rin-feature-item">
                <h2 class="rin-feature-title">{feat.title}</h2>
                <p class="rin-feature-desc">{feat.description}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Footer footerText={props.footerText} isZh={props.isZh} />
    </main>
  );
}
