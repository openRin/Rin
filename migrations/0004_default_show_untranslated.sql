UPDATE site_settings
SET value_json = json_set(value_json, '$.showUntranslatedInList', json('true'))
WHERE key = 'i18n.config'
  AND json_valid(value_json) = 1
  AND COALESCE(json_extract(value_json, '$.showUntranslatedInList'), 0) = 0;

UPDATE site_settings
SET value_json = CAST(COALESCE(CAST(value_json AS INTEGER), 1) + 1 AS TEXT)
WHERE key = 'cache.epoch';
