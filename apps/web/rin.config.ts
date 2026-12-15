import themeClassic from "@rin/theme-classic";
import themeNext from "@rin/theme-next";
import type { RinTheme } from "@rin/theme-sdk";
import themeShiue from "@rin/theme-shiue";

/**
 * Registered themes built into the Worker.
 * To optimize bundle size in single-theme deployments, prune unused themes here.
 */
export const REGISTERED_THEMES: readonly RinTheme[] = [themeNext, themeClassic, themeShiue];
