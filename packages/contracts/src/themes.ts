import type { LocalizedMetaMap } from "./localized-meta.ts";

export type ThemeSettingFieldBase<TType extends string, TValue> = {
  key: string;
  label: string;
  description?: string;
  type: TType;
  defaultValue: TValue;
};

export type ThemeSettingField =
  | ThemeSettingFieldBase<"text", string>
  | ThemeSettingFieldBase<"textarea", string>
  | ThemeSettingFieldBase<"color", string>
  | ThemeSettingFieldBase<"boolean", boolean>
  | (ThemeSettingFieldBase<"number", number> & { min?: number; max?: number; step?: number })
  | (ThemeSettingFieldBase<"select", string> & {
      options: ReadonlyArray<{ label: string; value: string }>;
    });

export type ThemeSettingsSchema = readonly ThemeSettingField[];

export type ThemeSettingValues = Record<string, string | number | boolean>;

export interface ThemeMetadata {
  id: string;
  name: string;
  version: string;
  description: string;
  i18n?: LocalizedMetaMap;
  author?: string;
  settingsSchema: ThemeSettingsSchema;
}
