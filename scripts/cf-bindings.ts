export interface RemoteWorkerBinding {
  type: string;
  name: string;
  bucket_name?: string;
  jurisdiction?: string;
  namespace_id?: string;
  id?: string;
  database_id?: string;
  queue_name?: string;
  delivery_delay?: number;
  service?: string;
  environment?: string;
  entrypoint?: string;
  index_name?: string;
  dataset?: string;
  certificate_id?: string;
  destination_address?: string;
  allowed_destination_addresses?: string[];
  allowed_sender_addresses?: string[];
  class_name?: string;
  script_name?: string;
  store_id?: string;
  secret_name?: string;
  simple?: { limit?: number; period?: number };
  [key: string]: unknown;
}

const SKIPPED_BINDING_TYPES = new Set([
  "plain_text",
  "json",
  "secret_text",
  "secret_key",
  "assets",
]);

function collectBindingNames(list: unknown, key: "binding" | "name", target: Set<string>): void {
  if (!Array.isArray(list)) return;
  for (const item of list) {
    if (item && typeof item === "object") {
      const value = (item as Record<string, unknown>)[key];
      if (typeof value === "string" && value) {
        target.add(value);
      }
    }
  }
}

function collectSingleBindingName(obj: unknown, target: Set<string>): void {
  if (obj && typeof obj === "object") {
    const value = (obj as Record<string, unknown>).binding;
    if (typeof value === "string" && value) {
      target.add(value);
    }
  }
}

function collectExistingBindingNames(config: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  collectBindingNames(config.d1_databases, "binding", names);
  collectBindingNames(config.r2_buckets, "binding", names);
  collectBindingNames(config.kv_namespaces, "binding", names);
  collectBindingNames(
    (config.queues as Record<string, unknown> | undefined)?.producers,
    "binding",
    names,
  );
  collectBindingNames(config.services, "binding", names);
  collectBindingNames(config.hyperdrive, "binding", names);
  collectBindingNames(config.vectorize, "binding", names);
  collectBindingNames(config.analytics_engine_datasets, "binding", names);
  collectBindingNames(config.mtls_certificates, "binding", names);
  collectBindingNames(config.send_email, "name", names);
  collectBindingNames(
    (config.durable_objects as Record<string, unknown> | undefined)?.bindings,
    "name",
    names,
  );
  collectBindingNames(config.secrets_store_secrets, "binding", names);
  collectBindingNames(config.ratelimits, "name", names);
  collectSingleBindingName(config.assets, names);
  collectSingleBindingName(config.ai, names);
  collectSingleBindingName(config.browser, names);
  collectSingleBindingName(config.images, names);
  collectSingleBindingName(config.version_metadata, names);
  return names;
}

function pushArrayEntry(
  config: Record<string, unknown>,
  key: string,
  entry: Record<string, unknown>,
): void {
  const existing = Array.isArray(config[key]) ? [...(config[key] as unknown[])] : [];
  existing.push(entry);
  config[key] = existing;
}

export async function fetchRemoteWorkerBindings(options: {
  accountId: string;
  apiToken: string;
  workerName: string;
  fetchImpl?: typeof fetch;
}): Promise<RemoteWorkerBinding[]> {
  const fetchFn = options.fetchImpl ?? fetch;
  const url = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/workers/scripts/${encodeURIComponent(options.workerName)}/settings`;

  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
      },
    });
    if (res.status === 404) {
      return [];
    }
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      console.warn(
        `Warning: could not fetch remote bindings for "${options.workerName}" (HTTP ${res.status}): ${detail.slice(0, 200)}`,
      );
      return [];
    }
    const body = (await res.json()) as {
      success?: boolean;
      result?: { bindings?: unknown };
    };
    if (!Array.isArray(body?.result?.bindings)) {
      return [];
    }
    return body.result.bindings.filter(
      (item): item is RemoteWorkerBinding =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as RemoteWorkerBinding).type === "string" &&
        typeof (item as RemoteWorkerBinding).name === "string",
    );
  } catch (err) {
    console.warn(`Warning: failed to fetch remote bindings for "${options.workerName}":`, err);
    return [];
  }
}

export function mergeRemoteBindingsIntoWranglerConfig(
  config: Record<string, unknown>,
  remoteBindings: readonly RemoteWorkerBinding[],
): { config: Record<string, unknown>; preserved: string[] } {
  const next: Record<string, unknown> = { ...config };
  const existingNames = collectExistingBindingNames(next);
  const preserved: string[] = [];

  for (const b of remoteBindings) {
    if (!b.name || SKIPPED_BINDING_TYPES.has(b.type) || existingNames.has(b.name)) {
      continue;
    }

    let added = true;
    switch (b.type) {
      case "r2_bucket": {
        if (!b.bucket_name) {
          added = false;
          break;
        }
        pushArrayEntry(next, "r2_buckets", {
          binding: b.name,
          bucket_name: b.bucket_name,
          ...(b.jurisdiction ? { jurisdiction: b.jurisdiction } : {}),
        });
        break;
      }
      case "kv_namespace": {
        if (!b.namespace_id) {
          added = false;
          break;
        }
        pushArrayEntry(next, "kv_namespaces", {
          binding: b.name,
          id: b.namespace_id,
        });
        break;
      }
      case "d1": {
        const databaseId = b.id ?? b.database_id;
        if (!databaseId) {
          added = false;
          break;
        }
        pushArrayEntry(next, "d1_databases", {
          binding: b.name,
          database_id: databaseId,
        });
        break;
      }
      case "queue": {
        if (!b.queue_name) {
          added = false;
          break;
        }
        const queuesObj =
          next.queues && typeof next.queues === "object"
            ? { ...(next.queues as Record<string, unknown>) }
            : {};
        const producers = Array.isArray(queuesObj.producers) ? [...queuesObj.producers] : [];
        producers.push({
          binding: b.name,
          queue: b.queue_name,
          ...(b.delivery_delay !== undefined ? { delivery_delay: b.delivery_delay } : {}),
        });
        queuesObj.producers = producers;
        next.queues = queuesObj;
        break;
      }
      case "service": {
        if (!b.service) {
          added = false;
          break;
        }
        pushArrayEntry(next, "services", {
          binding: b.name,
          service: b.service,
          ...(b.environment ? { environment: b.environment } : {}),
          ...(b.entrypoint ? { entrypoint: b.entrypoint } : {}),
        });
        break;
      }
      case "ai": {
        if (next.ai) {
          added = false;
          break;
        }
        next.ai = { binding: b.name };
        break;
      }
      case "browser": {
        if (next.browser) {
          added = false;
          break;
        }
        next.browser = { binding: b.name };
        break;
      }
      case "images": {
        if (next.images) {
          added = false;
          break;
        }
        next.images = { binding: b.name };
        break;
      }
      case "version_metadata": {
        if (next.version_metadata) {
          added = false;
          break;
        }
        next.version_metadata = { binding: b.name };
        break;
      }
      case "hyperdrive": {
        if (!b.id) {
          added = false;
          break;
        }
        pushArrayEntry(next, "hyperdrive", {
          binding: b.name,
          id: b.id,
        });
        break;
      }
      case "vectorize": {
        if (!b.index_name) {
          added = false;
          break;
        }
        pushArrayEntry(next, "vectorize", {
          binding: b.name,
          index_name: b.index_name,
        });
        break;
      }
      case "analytics_engine": {
        if (!b.dataset) {
          added = false;
          break;
        }
        pushArrayEntry(next, "analytics_engine_datasets", {
          binding: b.name,
          dataset: b.dataset,
        });
        break;
      }
      case "mtls_certificate": {
        if (!b.certificate_id) {
          added = false;
          break;
        }
        pushArrayEntry(next, "mtls_certificates", {
          binding: b.name,
          certificate_id: b.certificate_id,
        });
        break;
      }
      case "send_email": {
        pushArrayEntry(next, "send_email", {
          name: b.name,
          ...(b.destination_address ? { destination_address: b.destination_address } : {}),
          ...(b.allowed_destination_addresses
            ? { allowed_destination_addresses: b.allowed_destination_addresses }
            : {}),
          ...(b.allowed_sender_addresses
            ? { allowed_sender_addresses: b.allowed_sender_addresses }
            : {}),
        });
        break;
      }
      case "durable_object_namespace": {
        if (!b.class_name) {
          added = false;
          break;
        }
        const doObj =
          next.durable_objects && typeof next.durable_objects === "object"
            ? { ...(next.durable_objects as Record<string, unknown>) }
            : {};
        const bindings = Array.isArray(doObj.bindings) ? [...doObj.bindings] : [];
        bindings.push({
          name: b.name,
          class_name: b.class_name,
          ...(b.script_name ? { script_name: b.script_name } : {}),
          ...(b.environment ? { environment: b.environment } : {}),
        });
        doObj.bindings = bindings;
        next.durable_objects = doObj;
        break;
      }
      case "secrets_store_secret": {
        if (!b.store_id || !b.secret_name) {
          added = false;
          break;
        }
        pushArrayEntry(next, "secrets_store_secrets", {
          binding: b.name,
          store_id: b.store_id,
          secret_name: b.secret_name,
        });
        break;
      }
      case "ratelimit": {
        if (
          !b.namespace_id ||
          typeof b.simple?.limit !== "number" ||
          typeof b.simple?.period !== "number"
        ) {
          added = false;
          break;
        }
        pushArrayEntry(next, "ratelimits", {
          name: b.name,
          namespace_id: b.namespace_id,
          simple: {
            limit: b.simple.limit,
            period: b.simple.period,
          },
        });
        break;
      }
      default: {
        added = false;
        break;
      }
    }

    if (added) {
      existingNames.add(b.name);
      preserved.push(`${b.type}:${b.name}`);
    }
  }

  return { config: next, preserved };
}
