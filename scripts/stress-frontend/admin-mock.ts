import type { ServerResponse } from "node:http";

function writeJson(res: ServerResponse, body: unknown, status = 200): void {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(payload.byteLength),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

export function handleAdminApiMock(pathname: string, res: ServerResponse): void {
  if (pathname === "/api/v1/admin/bootstrap") {
    writeJson(res, {
      initialized: true,
      user: {
        id: "stress-admin",
        username: "admin",
        displayName: "Stress Admin",
        role: "admin",
        email: "admin@example.invalid",
      },
      permissions: ["site:manage", "entries:write", "media:write", "comments:moderate"],
      site: {
        siteName: "Rin Stress",
        siteFavicon: "",
        modules: { analytics: true, entries: true, comments: true, friends: true },
        cacheEpoch: 1,
        activeThemeId: "classic",
        timezone: "UTC",
      },
      resourceManifests: [],
    });
    return;
  }
  if (pathname === "/api/v1/admin/analytics/overview") {
    writeJson(res, {
      totalPv: 1280,
      totalEntries: 24,
      publishedEntries: 20,
      pendingComments: 2,
      pendingFriends: 1,
      topEntries: [
        {
          entryId: 1,
          slug: "mega-article",
          type: "post",
          status: "published",
          title: "Mega Article Stress Fixture",
          pv: 512,
          uv: 340,
        },
      ],
    });
    return;
  }
  if (pathname === "/api/v1/site" || pathname === "/api/v1/site/bootstrap") {
    writeJson(res, {
      site: {
        siteName: "Rin Stress",
        siteFavicon: "",
        modules: { analytics: true, entries: true },
        cacheEpoch: 1,
        activeThemeId: "classic",
        i18n: {
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN", "en"],
          showUntranslatedInList: true,
        },
      },
      themes: [
        {
          id: "classic",
          name: "Classic",
          description: "Default Rin theme",
          version: "1.0.0",
          author: "openRin",
        },
      ],
    });
    return;
  }
  if (pathname === "/api/v1/auth/me") {
    writeJson(res, {
      user: {
        id: "stress-admin",
        username: "admin",
        displayName: "Stress Admin",
        role: "admin",
      },
      permissions: ["site:manage"],
    });
    return;
  }
  if (pathname === "/api/v1/auth/setup/status") {
    writeJson(res, { initialized: true });
    return;
  }
  if (pathname === "/api/v1/admin/plugins/runtime") {
    writeJson(res, { plugins: [] });
    return;
  }
  if (pathname === "/api/v1/admin/resources/manifest") {
    writeJson(res, { resources: [] });
    return;
  }
  if (pathname === "/api/v1/admin/migrations") {
    writeJson(res, { pending: [], applied: [] });
    return;
  }
  if (pathname === "/api/v1/admin/tasks/summary") {
    writeJson(res, {
      activeJobs: [],
      recentFailures: [],
      cacheNotices: [],
      serverTime: new Date().toISOString(),
    });
    return;
  }
  if (pathname === "/api/v1/admin/settings") {
    writeJson(res, { settings: {}, siteName: "Rin Stress" });
    return;
  }
  writeJson(res, { items: [], total: 0 });
}
