/** @jsxImportSource @openrin/theme-sdk */
import { describe, expect, test } from "bun:test";
import {
  Avatar,
  Badge,
  Column,
  Container,
  Grid,
  Masonry,
  Row,
  renderHtmlDocument,
  Surface,
  Text,
} from "../index.ts";

describe("@openrin/theme-sdk layout and UI primitives", () => {
  test("renders semantic layout and surface primitives without utility bloat", async () => {
    const html = await renderHtmlDocument(
      <Container size="md">
        <Column gap={4}>
          <Row gap={3} align="center" justify="between" wrap>
            <Avatar name="Alice" size="sm" />
            <Text as="h2" size="lg" weight="semibold" tone="accent">
              Title
            </Text>
            <Badge tone="muted">Tag</Badge>
          </Row>
          <Grid cols={2} gap={4}>
            <Surface variant="elevated" padding="md" interactive>
              Card 1
            </Surface>
            <Surface variant="flat" padding="sm">
              Card 2
            </Surface>
          </Grid>
          <Masonry cols={2}>
            <Surface>Item</Surface>
          </Masonry>
        </Column>
      </Container>,
    );

    expect(html).toContain('class="rin-container" data-size="md"');
    expect(html).toContain('class="rin-column" data-gap="4"');
    expect(html).toContain(
      'class="rin-row" data-gap="3" data-align="center" data-justify="between" data-wrap="true"',
    );
    expect(html).toContain('class="rin-avatar" data-size="sm"');
    expect(html).toContain('class="rin-badge" data-tone="muted"');
    expect(html).toContain('class="rin-grid" data-cols="2" data-gap="4"');
    expect(html).toContain(
      'class="rin-surface" data-variant="elevated" data-padding="md" data-interactive="true"',
    );
    expect(html).toContain('class="rin-masonry" data-cols="2"');
  });
});
