import type { SupportedLocale } from "@openrin/contracts";

export interface StatusPageLabels {
  readonly navStatus: string;
  readonly navIncidents: string;
  readonly serviceStatusTitle: string;
  readonly overallOperational: string;
  readonly overallDegraded: string;
  readonly overallOutage: string;
  readonly overallEmpty: string;
  readonly defaultSubtitle: string;
  readonly monitoredServices: (count: number) => string;
  readonly liveSummary: (ok: number, total: number, incidents: number, utc: string) => string;
  readonly liveActive: string;
  readonly activeIncidents: string;
  readonly recentResolvedIncidents: string;
  readonly noMonitorsTitle: string;
  readonly noMonitorsDesc: string;
  readonly openMonitorsConsole: string;
  readonly badgeLabel: string;
  readonly uptimeLabel: (pct: number) => string;
  readonly noSample: string;
  readonly recentChecksAria: (name: string) => string;
  readonly startedPrefix: string;
  readonly resolvedPrefix: string;
  readonly allIncidents: string;
  readonly incidentHistory: string;
  readonly noIncidents: string;
  readonly sourcePrefix: string;
  readonly statusMap: Record<string, string>;
}

const LABELS: Record<SupportedLocale, StatusPageLabels> = {
  en: {
    navStatus: "Status",
    navIncidents: "Incidents",
    serviceStatusTitle: "Service Status",
    overallOperational: "All Systems Operational",
    overallDegraded: "Partial System Degradation",
    overallOutage: "Active Service Outage",
    overallEmpty: "No Monitors Configured Yet",
    defaultSubtitle: "Real-time edge availability & incident status",
    monitoredServices: (count) => `${count} monitored service(s)`,
    liveSummary: (ok, total, incidents, utc) =>
      `${ok}/${total} operational · ${incidents} active incident(s) · ${utc} UTC`,
    liveActive: "Live status active",
    activeIncidents: "Active Incidents",
    recentResolvedIncidents: "Recent Resolved Incidents",
    noMonitorsTitle: "No monitors configured yet",
    noMonitorsDesc: "Add your first HTTP probe target from the Admin Console under Monitors.",
    openMonitorsConsole: "Open Monitors Console",
    badgeLabel: "badge",
    uptimeLabel: (pct) => `${pct}% uptime`,
    noSample: "No sample",
    recentChecksAria: (name) => `${name} recent checks`,
    startedPrefix: "Started",
    resolvedPrefix: "Resolved",
    allIncidents: "All Incidents",
    incidentHistory: "Incident History",
    noIncidents: "No incidents recorded.",
    sourcePrefix: "Source",
    statusMap: {
      operational: "Operational",
      degraded: "Degraded",
      down: "Down",
      unknown: "Unknown",
      investigating: "Investigating",
      identified: "Identified",
      monitoring: "Monitoring",
      resolved: "Resolved",
      critical: "Critical",
      major: "Major",
      minor: "Minor",
    },
  },
  "zh-CN": {
    navStatus: "服务状态",
    navIncidents: "故障历史",
    serviceStatusTitle: "服务状态",
    overallOperational: "所有系统运行正常",
    overallDegraded: "部分服务性能降级",
    overallOutage: "存在服务中断故障",
    overallEmpty: "暂未配置监控目标",
    defaultSubtitle: "边缘节点实时可用性与故障动态",
    monitoredServices: (count) => `正在监控 ${count} 项服务`,
    liveSummary: (ok, total, incidents, utc) =>
      `${ok}/${total} 项正常 · ${incidents} 起进行中故障 · ${utc} UTC`,
    liveActive: "实时状态已连接",
    activeIncidents: "当前故障",
    recentResolvedIncidents: "近期已恢复故障",
    noMonitorsTitle: "暂未配置监控目标",
    noMonitorsDesc: "请前往管理后台「监控目标」中添加第一个 HTTP 探测目标。",
    openMonitorsConsole: "打开监控管理",
    badgeLabel: "徽章",
    uptimeLabel: (pct) => `可用率 ${pct}%`,
    noSample: "暂无采样",
    recentChecksAria: (name) => `${name} 最近探测记录`,
    startedPrefix: "开始于",
    resolvedPrefix: "恢复于",
    allIncidents: "全部故障",
    incidentHistory: "故障历史记录",
    noIncidents: "暂无故障记录。",
    sourcePrefix: "来源",
    statusMap: {
      operational: "运行正常",
      degraded: "性能降级",
      down: "服务中断",
      unknown: "未知",
      investigating: "排查中",
      identified: "已定位",
      monitoring: "观察中",
      resolved: "已恢复",
      critical: "严重",
      major: "重要",
      minor: "轻微",
    },
  },
  "zh-TW": {
    navStatus: "服務狀態",
    navIncidents: "故障歷史",
    serviceStatusTitle: "服務狀態",
    overallOperational: "所有系統運作正常",
    overallDegraded: "部分服務效能降級",
    overallOutage: "目前有服務中斷",
    overallEmpty: "尚未設定監控目標",
    defaultSubtitle: "邊緣節點即時可用性與故障動態",
    monitoredServices: (count) => `正在監控 ${count} 項服務`,
    liveSummary: (ok, total, incidents, utc) =>
      `${ok}/${total} 項正常 · ${incidents} 起進行中故障 · ${utc} UTC`,
    liveActive: "即時狀態已連線",
    activeIncidents: "目前故障",
    recentResolvedIncidents: "近期已恢復故障",
    noMonitorsTitle: "尚未設定監控目標",
    noMonitorsDesc: "請前往管理後台「監控目標」新增第一個 HTTP 探測目標。",
    openMonitorsConsole: "開啟監控管理",
    badgeLabel: "徽章",
    uptimeLabel: (pct) => `可用率 ${pct}%`,
    noSample: "暫無取樣",
    recentChecksAria: (name) => `${name} 最近探測紀錄`,
    startedPrefix: "開始於",
    resolvedPrefix: "恢復於",
    allIncidents: "全部故障",
    incidentHistory: "故障歷史紀錄",
    noIncidents: "暫無故障紀錄。",
    sourcePrefix: "來源",
    statusMap: {
      operational: "運作正常",
      degraded: "效能降級",
      down: "服務中斷",
      unknown: "未知",
      investigating: "排查中",
      identified: "已定位",
      monitoring: "觀察中",
      resolved: "已恢復",
      critical: "嚴重",
      major: "重要",
      minor: "輕微",
    },
  },
  ja: {
    navStatus: "ステータス",
    navIncidents: "インシデント",
    serviceStatusTitle: "サービスステータス",
    overallOperational: "すべてのシステムは正常です",
    overallDegraded: "一部サービスでパフォーマンスが低下しています",
    overallOutage: "サービス障害が発生しています",
    overallEmpty: "監視ターゲットが未設定です",
    defaultSubtitle: "エッジ稼働状況とインシデント速報",
    monitoredServices: (count) => `${count} 件のサービスを監視中`,
    liveSummary: (ok, total, incidents, utc) =>
      `${ok}/${total} 稼働中 · 対応中インシデント ${incidents} 件 · ${utc} UTC`,
    liveActive: "ライブステータス稼働中",
    activeIncidents: "発生中のインシデント",
    recentResolvedIncidents: "最近の解決済みインシデント",
    noMonitorsTitle: "監視ターゲットがまだありません",
    noMonitorsDesc: "管理画面の「監視ターゲット」から最初の HTTP プローブを追加してください。",
    openMonitorsConsole: "監視管理を開く",
    badgeLabel: "バッジ",
    uptimeLabel: (pct) => `稼働率 ${pct}%`,
    noSample: "サンプルなし",
    recentChecksAria: (name) => `${name} の最近のチェック結果`,
    startedPrefix: "発生",
    resolvedPrefix: "復旧",
    allIncidents: "すべてのインシデント",
    incidentHistory: "インシデント履歴",
    noIncidents: "インシデントの記録はありません。",
    sourcePrefix: "発生元",
    statusMap: {
      operational: "正常稼働",
      degraded: "低下",
      down: "停止中",
      unknown: "不明",
      investigating: "調査中",
      identified: "特定済み",
      monitoring: "監視中",
      resolved: "解決済み",
      critical: "緊急",
      major: "重要",
      minor: "軽微",
    },
  },
};

export function getStatusLabels(locale?: string): StatusPageLabels {
  if (locale && locale in LABELS) {
    return LABELS[locale as SupportedLocale];
  }
  return LABELS.en;
}
