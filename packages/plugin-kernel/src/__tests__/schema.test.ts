import { describe, expect, test } from "bun:test";
import {
  maskSecretFields,
  mergeSecretConfigUpdate,
  type PluginConfigSchema,
  resolvePluginConfig,
  SECRET_MASK_SENTINEL,
  validatePluginConfig,
} from "../schema.ts";

const TEST_SCHEMA: PluginConfigSchema = [
  { key: "enabledFeature", label: "Feature", type: "boolean", defaultValue: true },
  { key: "apiKey", label: "API Key", type: "secret", required: true },
  {
    key: "endpoint",
    label: "Endpoint",
    type: "url",
    when: { field: "enabledFeature", equals: true },
  },
  {
    key: "advanced",
    label: "Advanced",
    type: "group",
    fields: [{ key: "retries", label: "Retries", type: "number", defaultValue: 2, min: 0, max: 5 }],
  },
];

describe("plugin-kernel schema", () => {
  test("resolves defaults, validates types, and enforces conditional required fields", () => {
    const defaults = resolvePluginConfig(TEST_SCHEMA, undefined);
    expect(defaults).toEqual({ enabledFeature: true, retries: 2 });

    const invalid = validatePluginConfig(TEST_SCHEMA, { apiKey: "", retries: 10 });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.issues.length).toBeGreaterThanOrEqual(2);
    }

    const valid = validatePluginConfig(TEST_SCHEMA, {
      apiKey: "sk-123",
      endpoint: "https://example.com",
      retries: 3,
    });
    expect(valid.ok).toBe(true);
  });

  test("masks secret fields and preserves untouched secrets on update", () => {
    const masked = maskSecretFields(TEST_SCHEMA, { apiKey: "sk-real-secret", retries: 2 });
    expect(masked.apiKey).toBe(SECRET_MASK_SENTINEL);

    const mergedKeep = mergeSecretConfigUpdate(
      TEST_SCHEMA,
      { apiKey: "sk-real-secret" },
      { apiKey: SECRET_MASK_SENTINEL, retries: 4 },
    );
    expect(mergedKeep.apiKey).toBe("sk-real-secret");
    expect(mergedKeep.retries).toBe(4);

    const mergedReplace = mergeSecretConfigUpdate(
      TEST_SCHEMA,
      { apiKey: "sk-real-secret" },
      { apiKey: "sk-new-secret" },
    );
    expect(mergedReplace.apiKey).toBe("sk-new-secret");
  });
});
