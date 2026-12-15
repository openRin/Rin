import type vueServerRenderer from "@astrojs/vue-renderer/server.js";

type RenderArgs = Parameters<typeof vueServerRenderer.renderToStaticMarkup>;

const renderer = {
  name: "@astrojs/vue",
  async check(Component: unknown): Promise<boolean> {
    if (typeof Component !== "object" || Component === null) return false;
    const c = Component as Record<string, unknown>;
    return Boolean(c.ssrRender || c.__ssrInlineRender || typeof c.setup === "function");
  },
  async renderToStaticMarkup(
    this: ThisParameterType<typeof vueServerRenderer.renderToStaticMarkup>,
    Component: RenderArgs[0],
    inputProps: RenderArgs[1],
    slotted: RenderArgs[2],
    metadata?: RenderArgs[3],
  ) {
    const mod = await import("@astrojs/vue-renderer/server.js");
    return mod.default.renderToStaticMarkup.call(this, Component, inputProps, slotted, metadata);
  },
  supportsAstroStaticSlot: true,
};

export default renderer;
