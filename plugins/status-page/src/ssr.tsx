/** @jsxImportSource @openrin/theme-sdk */
import { isMissingTableError } from "@openrin/core/fast-reader";
import { defineSsrPlugin } from "@openrin/plugin-kernel/ssr";
import {
  Badge,
  Column,
  Container,
  Icon,
  type RinTheme,
  Row,
  Text,
  type ThemeSiteViewModel,
} from "@openrin/theme-sdk";
import { Activity, AlertTriangle, ArrowLeft, CheckCircle2, Clock } from "lucide";
import { renderStatusBadgeSvg } from "./badge.ts";
import {
  fetchIncidentDetail,
  fetchIncidentsList,
  fetchMonitorBadgeData,
  fetchStatusOverview,
  type IncidentDetailData,
  type StatusIncidentItem,
  type StatusOverviewData,
} from "./data.ts";

const INCIDENT_DETAIL_RE = /^\/incidents\/(\d+)$/;
const BADGE_RE = /^\/badge\/([a-z0-9-]+)\.svg$/;

function overallLabel(overall: StatusOverviewData["overall"]): string {
  if (overall === "operational") return "All Systems Operational";
  if (overall === "degraded") return "Partial System Degradation";
  if (overall === "outage") return "Active Service Outage";
  return "No Monitors Configured Yet";
}

function statusTone(status: string): "success" | "warning" | "muted" {
  if (status === "operational" || status === "resolved") return "success";
  if (
    status === "degraded" ||
    status === "identified" ||
    status === "minor" ||
    status === "down" ||
    status === "investigating" ||
    status === "critical" ||
    status === "major"
  ) {
    return "warning";
  }
  return "muted";
}

function isDangerStatus(status: string): boolean {
  return status === "down" || status === "investigating" || status === "critical";
}

function renderStatusBadge(status: string) {
  return (
    <Badge
      tone={statusTone(status)}
      class={isDangerStatus(status) ? "status-badge-danger" : undefined}
    >
      {status}
    </Badge>
  );
}

function renderIncidentSummaryCard(inc: StatusIncidentItem) {
  return (
    <article key={inc.id} class="status-incident-card">
      <Row gap={2} align="center" justify="between" wrap>
        <a class="status-incident-link" href={`/incidents/${inc.id}`}>
          {inc.title}
        </a>
        <Row gap={2} align="center">
          {renderStatusBadge(inc.severity)}
          {renderStatusBadge(inc.status)}
        </Row>
      </Row>
      {inc.summary ? (
        <Text size="sm" tone="muted">
          {inc.summary}
        </Text>
      ) : null}
      <Text size="xs" tone="muted">
        Started {inc.startedAt}
        {inc.resolvedAt ? ` · Resolved ${inc.resolvedAt}` : ""}
      </Text>
    </article>
  );
}

export const statusPageSsrPlugin = defineSsrPlugin({
  id: "status-page",
  inject: { required: ["ssr"] },
  apply(ctx) {
    const ssr = ctx.require("ssr");

    ctx.onDispose(ssr.addNavItem(() => ({ label: "Status", path: "/" }), { order: 0 }));
    ctx.onDispose(
      ssr.addNavItem(() => ({ label: "Incidents", path: "/incidents" }), { order: 10 }),
    );

    ctx.onDispose(
      ssr.addPage<StatusOverviewData>({
        id: "status-page:home",
        priority: 10,
        mode: "status",
        match: (path) => (path === "/" ? {} : null),
        async load(matchCtx) {
          const data = await fetchStatusOverview(matchCtx.db);
          return { data };
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const Layout = t.Layout;
          const grouped = new Map<string, typeof data.monitors>();
          for (const m of data.monitors) {
            const list = grouped.get(m.groupName) ?? [];
            list.push(m);
            grouped.set(m.groupName, list);
          }

          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title={s.siteName || "Service Status"}
            >
              <Container>
                <div class="status-shell">
                  <section class="status-banner" data-state={data.overall}>
                    <Row gap={3} align="center">
                      <Icon
                        icon={
                          data.overall === "operational"
                            ? CheckCircle2
                            : data.overall === "empty"
                              ? Activity
                              : AlertTriangle
                        }
                        size={20}
                      />
                      <Column gap={1}>
                        <Text as="h1" size="lg" weight="bold">
                          {overallLabel(data.overall)}
                        </Text>
                        <Text size="xs" tone="muted">
                          {s.siteDescription || "Real-time edge availability & incident status"}
                        </Text>
                      </Column>
                    </Row>
                    <div class="status-live-bar" data-cf-live="status:pulse">
                      <span class="status-live-dot" data-state={data.overall} />
                      <span>{data.monitors.length} monitored service(s)</span>
                    </div>
                  </section>

                  {data.activeIncidents.length > 0 ? (
                    <Column gap={3}>
                      <Text as="h2" size="md" weight="semibold">
                        Active Incidents
                      </Text>
                      {data.activeIncidents.map(renderIncidentSummaryCard)}
                    </Column>
                  ) : null}

                  {data.monitors.length === 0 ? (
                    <section class="status-empty-card">
                      <Text weight="semibold">No monitors configured yet</Text>
                      <Text size="sm" tone="muted">
                        Add your first HTTP probe target from the Admin Console under Monitors.
                      </Text>
                      {s.embeddedAdminEnabled ? (
                        <a class="status-back-link" href="/admin/resources/monitors/targets">
                          Open Monitors Console
                        </a>
                      ) : null}
                    </section>
                  ) : null}

                  {[...grouped.entries()].map(([groupName, monitors]) => (
                    <section key={groupName} class="status-group-card">
                      <Text as="h2" size="sm" weight="semibold" tone="muted">
                        {groupName}
                      </Text>
                      {monitors.map((m) => {
                        const padded = Array.from({ length: 30 }, (_, idx) => {
                          const offset = 30 - m.recentChecks.length;
                          return idx >= offset ? m.recentChecks[idx - offset] : null;
                        });
                        return (
                          <div key={m.id} class="status-monitor-row">
                            <div class="status-monitor-head">
                              <Row gap={2} align="center">
                                <Text weight="semibold">{m.name}</Text>
                                <a class="status-badge-link" href={`/badge/${m.slug}.svg`}>
                                  badge
                                </a>
                              </Row>
                              <div class="status-monitor-meta">
                                <span>{m.uptimePct}% uptime</span>
                                {m.lastLatencyMs !== null ? (
                                  <span>{m.lastLatencyMs} ms</span>
                                ) : null}
                                {renderStatusBadge(m.status)}
                              </div>
                            </div>
                            <div
                              class="status-bars"
                              role="img"
                              aria-label={`${m.name} recent checks`}
                            >
                              {padded.map((check, i) => (
                                <span
                                  key={i}
                                  class="status-bar"
                                  data-state={check?.status ?? "empty"}
                                  title={
                                    check
                                      ? `${check.status} · ${check.latencyMs}ms · ${check.checkedAt}`
                                      : "No sample"
                                  }
                                />
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </section>
                  ))}

                  {data.recentIncidents.length > 0 ? (
                    <Column gap={3}>
                      <Text as="h2" size="md" weight="semibold">
                        Recent Resolved Incidents
                      </Text>
                      {data.recentIncidents.map(renderIncidentSummaryCard)}
                    </Column>
                  ) : null}
                </div>
              </Container>
            </Layout>
          );
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage<{ list?: StatusIncidentItem[]; detail?: IncidentDetailData }>({
        id: "status-page:incidents",
        priority: 10,
        mode: "incidents",
        match: (path): Record<string, string> | null => {
          if (path === "/incidents") return {};
          const m = path.match(INCIDENT_DETAIL_RE);
          return m ? { id: m[1]! } : null;
        },
        async load(matchCtx, params) {
          if (params.id) {
            const detail = await fetchIncidentDetail(matchCtx.db, Number(params.id));
            if (!detail) return null;
            return { data: { detail } };
          }
          const list = await fetchIncidentsList(matchCtx.db);
          return { data: { list } };
        },
        render({ data, theme, site, render, slots }) {
          const t = theme as unknown as RinTheme;
          const s = site as unknown as ThemeSiteViewModel;
          const Layout = t.Layout;
          if (data.detail) {
            const { incident, updates } = data.detail;
            return (
              <Layout
                site={s}
                render={render as never}
                headerActions={slots.headerActions as never}
                title={incident.title}
              >
                <Container>
                  <div class="status-shell">
                    <a class="status-back-link" href="/incidents">
                      <Icon icon={ArrowLeft} size={14} />
                      <span>All Incidents</span>
                    </a>
                    <Column gap={2}>
                      <Row gap={2} align="center" wrap>
                        {renderStatusBadge(incident.severity)}
                        {renderStatusBadge(incident.status)}
                        <Text size="xs" tone="muted">
                          Source: {incident.source}
                        </Text>
                      </Row>
                      <Text as="h1" size="xl" weight="bold">
                        {incident.title}
                      </Text>
                      {incident.summary ? <Text tone="muted">{incident.summary}</Text> : null}
                    </Column>
                    <section class="status-timeline">
                      {updates.map((u) => (
                        <div key={u.id} class="status-timeline-item">
                          <Row gap={2} align="center">
                            <Icon icon={Clock} size={14} />
                            {renderStatusBadge(u.status)}
                            <Text size="xs" tone="muted">
                              {u.createdAt}
                            </Text>
                          </Row>
                          <Text size="sm">{u.message}</Text>
                        </div>
                      ))}
                    </section>
                  </div>
                </Container>
              </Layout>
            );
          }

          const list = data.list ?? [];
          return (
            <Layout
              site={s}
              render={render as never}
              headerActions={slots.headerActions as never}
              title="Incidents"
            >
              <Container>
                <div class="status-shell">
                  <Text as="h1" size="xl" weight="bold">
                    Incident History
                  </Text>
                  {list.length > 0 ? (
                    <Column gap={3}>{list.map(renderIncidentSummaryCard)}</Column>
                  ) : (
                    <Text tone="muted">No incidents recorded.</Text>
                  )}
                </div>
              </Container>
            </Layout>
          );
        },
      }),
    );

    ctx.onDispose(
      ssr.addPage<null>({
        id: "status-page:badge",
        priority: 20,
        mode: "badge",
        match: (path) => {
          const m = path.match(BADGE_RE);
          return m ? { slug: m[1]! } : null;
        },
        async load(matchCtx, params) {
          const monitor = await fetchMonitorBadgeData(matchCtx.db, params.slug ?? "");
          if (!monitor) return null;
          return {
            data: null,
            rawResponse: {
              body: renderStatusBadgeSvg(monitor),
              contentType: "image/svg+xml; charset=utf-8",
              cacheControl: "public, max-age=60, s-maxage=120",
            },
          };
        },
        render: () => null,
      }),
    );

    ctx.onDispose(
      ssr.addLiveFragment("status:pulse", {
        cacheable: true,
        maxAge: 15,
        trustedHtml: true,
        async render({ db }) {
          if (!db) {
            return `<span class="status-live-dot" data-state="operational"></span><span>Live status active</span>`;
          }
          let total = 0;
          let down = 0;
          let activeIncidents = 0;
          try {
            const mon = await db
              .prepare(
                "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'down' THEN 1 ELSE 0 END) AS down FROM status_monitors WHERE enabled = 1",
              )
              .first<{ total?: number; down?: number }>();
            total = Number(mon?.total ?? 0);
            down = Number(mon?.down ?? 0);
          } catch (err) {
            if (!isMissingTableError(err)) throw err;
          }
          try {
            const inc = await db
              .prepare("SELECT COUNT(*) AS cnt FROM status_incidents WHERE status != 'resolved'")
              .first<{ cnt?: number }>();
            activeIncidents = Number(inc?.cnt ?? 0);
          } catch (err) {
            if (!isMissingTableError(err)) throw err;
          }
          const state = down > 0 || activeIncidents > 0 ? "outage" : "operational";
          const nowUtc = new Date().toISOString().slice(11, 19);
          return `<span class="status-live-dot" data-state="${state}"></span><span>${total - down}/${total} operational · ${activeIncidents} active incident(s) · ${nowUtc} UTC</span>`;
        },
      }),
    );
  },
});

export default statusPageSsrPlugin;
