import type { DemoModeInfo } from "@openrin/contracts";
import type { RinEnv } from "../env.ts";

export interface DemoCredentials {
  username: string;
  password: string;
  resetInterval: string;
}

export function isDemoMode(env: Pick<RinEnv, "RIN_DEMO_MODE">): boolean {
  return env.RIN_DEMO_MODE === "true";
}

export function getDemoCredentials(
  env: Pick<RinEnv, "RIN_DEMO_USERNAME" | "RIN_DEMO_PASSWORD" | "RIN_DEMO_RESET_INTERVAL">,
): DemoCredentials {
  return {
    username: env.RIN_DEMO_USERNAME?.trim() || "demo",
    password: env.RIN_DEMO_PASSWORD?.trim() || "demo1234",
    resetInterval: env.RIN_DEMO_RESET_INTERVAL?.trim() || "hourly",
  };
}

export function getDemoInfo(
  env: Pick<
    RinEnv,
    "RIN_DEMO_MODE" | "RIN_DEMO_USERNAME" | "RIN_DEMO_PASSWORD" | "RIN_DEMO_RESET_INTERVAL"
  >,
): DemoModeInfo | undefined {
  if (!isDemoMode(env)) {
    return undefined;
  }
  const creds = getDemoCredentials(env);
  return {
    enabled: true,
    username: creds.username,
    password: creds.password,
    resetInterval: creds.resetInterval,
  };
}
