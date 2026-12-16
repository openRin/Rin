import type { DemoModeInfo, UserDTO } from "@openrin/contracts";
import { reactive } from "vue";
import { apiClient } from "./api-client.ts";

export const sessionState = reactive({
  initialized: null as boolean | null,
  demo: null as DemoModeInfo | null,
  user: null as UserDTO | null,
  userChecked: false,
});

let setupInFlight: Promise<boolean> | null = null;
let userInFlight: Promise<UserDTO | null> | null = null;

export async function ensureSetupStatus(force = false): Promise<boolean> {
  if (!force && sessionState.initialized === true) {
    return true;
  }
  if (setupInFlight && !force) {
    return setupInFlight;
  }
  setupInFlight = apiClient
    .getSetupStatus()
    .then((status) => {
      sessionState.initialized = status.initialized;
      sessionState.demo = status.demo ?? null;
      return status.initialized;
    })
    .finally(() => {
      setupInFlight = null;
    });
  return setupInFlight;
}

export async function ensureCurrentUser(force = false): Promise<UserDTO | null> {
  if (!force && sessionState.userChecked) {
    return sessionState.user;
  }
  if (userInFlight && !force) {
    return userInFlight;
  }
  userInFlight = apiClient
    .getMe()
    .then((res) => {
      sessionState.user = res.user;
      sessionState.userChecked = true;
      return res.user;
    })
    .catch(() => {
      sessionState.user = null;
      sessionState.userChecked = false;
      return null;
    })
    .finally(() => {
      userInFlight = null;
    });
  return userInFlight;
}

export function setSessionUser(user: UserDTO | null): void {
  sessionState.user = user;
  sessionState.userChecked = user !== null;
}

export function markInitialized(): void {
  sessionState.initialized = true;
}

export function clearSession(): void {
  sessionState.user = null;
  sessionState.userChecked = false;
}
