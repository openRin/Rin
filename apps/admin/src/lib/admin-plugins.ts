import type { Component } from "vue";

export interface RinAdminPlugin {
  id: string;
  loginNotice?: Component;
  topbarBadge?: Component;
}
