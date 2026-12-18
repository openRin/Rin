import type { PostDeployHookContext } from "@openrin/cli";
import {
  assertDistinctMirrorBucket,
  buildMirrorWorkerRoutes,
  ensureMirrorBootstrapIndex,
  ensureMirrorZoneRules,
  ensureR2Bucket,
  ensureR2CustomDomain,
  purgeZoneUrls,
  resolveMirrorConfig,
  resolveZoneForDomain,
  uploadMirrorAssets,
} from "./sync-r2-mirror.ts";

function isPermissionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("Authentication error") || msg.includes("code: 10000") || msg.includes("7403")
  );
}

function getMirrorContext(ctx: PostDeployHookContext) {
  const { mirrorDomains, siteBucketName } = resolveMirrorConfig(
    process.env,
    ctx.workerName,
    ctx.remoteBindings as never,
  );
  const mediaBucketName = process.env.MEDIA_BUCKET_NAME?.trim() || "";
  const zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim() || "";
  const zoneName = process.env.CLOUDFLARE_ZONE_NAME?.trim() || "";
  return { mirrorDomains, siteBucketName, mediaBucketName, zoneId, zoneName };
}

export async function prepareConfig(ctx: PostDeployHookContext): Promise<void> {
  const { apiToken, accountId, root, distConfig } = ctx;
  const { mirrorDomains, siteBucketName, mediaBucketName } = getMirrorContext(ctx);
  let { zoneId, zoneName } = getMirrorContext(ctx);
  const hasCustomDomains = Array.isArray(distConfig.routes) && distConfig.routes.length > 0;

  if (!hasCustomDomains && mirrorDomains.length > 0) {
    if ((!zoneId || !zoneName) && apiToken) {
      const resolvedZone = await resolveZoneForDomain({ domain: mirrorDomains[0]!, apiToken });
      if (resolvedZone) {
        zoneId ||= resolvedZone.zoneId;
        zoneName ||= resolvedZone.zoneName;
      }
    }
    if (siteBucketName) {
      const bucketRes = await ensureR2Bucket({
        accountId,
        apiToken,
        bucketName: siteBucketName,
        root,
      });
      if (bucketRes.ok) {
        console.log(
          bucketRes.created
            ? `Created R2 mirror bucket "${siteBucketName}".`
            : `Using existing R2 mirror bucket "${siteBucketName}".`,
        );
      } else {
        console.warn(
          `Skipped auto-creating R2 mirror bucket "${siteBucketName}": ${bucketRes.skippedReason}`,
        );
      }
    }
    distConfig.routes = buildMirrorWorkerRoutes(mirrorDomains, zoneName || undefined);
    distConfig.vars = {
      ...(distConfig.vars ?? {}),
      SITE_ORIGIN: `https://${mirrorDomains[0]}`,
    };
  }

  if (siteBucketName) {
    const existingBuckets = Array.isArray(distConfig.r2_buckets) ? distConfig.r2_buckets : [];
    if (!existingBuckets.some((b) => b.binding === "SITE_BUCKET")) {
      distConfig.r2_buckets = [
        ...existingBuckets,
        { binding: "SITE_BUCKET", bucket_name: siteBucketName },
      ];
    }
  }

  if (mediaBucketName) {
    const bucketRes = await ensureR2Bucket({
      accountId,
      apiToken,
      bucketName: mediaBucketName,
      root,
    });
    if (bucketRes.ok) {
      console.log(
        bucketRes.created
          ? `Created R2 media bucket "${mediaBucketName}".`
          : `Using existing R2 media bucket "${mediaBucketName}".`,
      );
    } else {
      console.warn(
        `Skipped auto-creating R2 media bucket "${mediaBucketName}": ${bucketRes.skippedReason}`,
      );
    }
    const existingBuckets = Array.isArray(distConfig.r2_buckets) ? distConfig.r2_buckets : [];
    if (!existingBuckets.some((b) => b.binding === "MEDIA_BUCKET")) {
      distConfig.r2_buckets = [
        ...existingBuckets,
        { binding: "MEDIA_BUCKET", bucket_name: mediaBucketName },
      ];
    }
  }

  assertDistinctMirrorBucket(distConfig.r2_buckets);
}

export async function postDeploy(ctx: PostDeployHookContext): Promise<string | null> {
  const { root, workerName, apiToken, accountId, isWorkersCi, clientDistDir } = ctx;
  const { mirrorDomains, siteBucketName } = getMirrorContext(ctx);
  let { zoneId } = getMirrorContext(ctx);

  if (siteBucketName) {
    try {
      const uploadedCount = await uploadMirrorAssets({
        clientDistDir,
        bucketName: siteBucketName,
        accountId,
        apiToken,
        root,
      });
      console.log(
        `Synced ${uploadedCount} static asset(s) to R2 mirror bucket "${siteBucketName}".`,
      );
      const bootstrapped = await ensureMirrorBootstrapIndex({
        accountId,
        apiToken,
        bucketName: siteBucketName,
        root,
      });
      if (bootstrapped) {
        console.log(`Seeded /admin/setup redirect index.html in "${siteBucketName}".`);
      }
    } catch (err) {
      if (isWorkersCi && isPermissionError(err)) {
        console.warn(
          `Build token lacks R2 permission; skipped uploading assets to "${siteBucketName}".`,
        );
      } else {
        throw err;
      }
    }
  }

  if (mirrorDomains.length > 0) {
    if (!zoneId && apiToken) {
      const resolvedZone = await resolveZoneForDomain({ domain: mirrorDomains[0]!, apiToken });
      if (resolvedZone) zoneId = resolvedZone.zoneId;
    }
    const attachedMirrorDomains: string[] = [];
    const failedMirrorDomains: string[] = [];
    if (siteBucketName && zoneId) {
      for (const domain of mirrorDomains) {
        const domainRes = await ensureR2CustomDomain({
          accountId,
          apiToken,
          bucketName: siteBucketName,
          domain,
          zoneId,
          workerName,
          root,
        });
        if (domainRes.ok) {
          attachedMirrorDomains.push(domain);
          console.log(
            domainRes.created
              ? `Attached R2 custom domain "${domain}" to "${siteBucketName}".`
              : `R2 custom domain "${domain}" already attached to "${siteBucketName}".`,
          );
        } else {
          failedMirrorDomains.push(`${domain}: ${domainRes.skippedReason}`);
          console.warn(
            `Failed attaching R2 custom domain "${domain}" to "${siteBucketName}": ${domainRes.skippedReason}`,
          );
        }
      }
    }
    if (zoneId && apiToken) {
      if (attachedMirrorDomains.length > 0) {
        try {
          await ensureMirrorZoneRules({ zoneId, apiToken, domains: attachedMirrorDomains });
          console.log(
            `Updated Cloudflare Zone Transform & Cache Rules for ${attachedMirrorDomains.join(", ")}.`,
          );
          await purgeZoneUrls({
            zoneId,
            apiToken,
            urls: attachedMirrorDomains.flatMap((d) => [
              `https://${d}/`,
              `https://${d}/index.html`,
            ]),
          });
        } catch (err) {
          console.warn(
            `Skipped updating Cloudflare Zone Transform & Cache Rules: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (failedMirrorDomains.length > 0) {
        throw new Error(
          `R2 mirror custom domain attachment failed (${failedMirrorDomains.join("; ")}); skipped Zone Transform Rules to avoid breaking the live site.`,
        );
      }
    } else {
      console.warn(
        `CLOUDFLARE_API_TOKEN is not set; skipped automatic Zone ID lookup and Cloudflare Transform/Cache Rules for ${mirrorDomains.join(", ")}.`,
      );
    }
  }

  return mirrorDomains[0] ? `https://${mirrorDomains[0]}` : null;
}
