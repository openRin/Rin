-- Drop unused static engine tables and register media_references under media

DROP TABLE IF EXISTS static_revalidation_queue;
DROP TABLE IF EXISTS static_tag_index;
DROP TABLE IF EXISTS static_pages;

INSERT OR IGNORE INTO plugin_tables (plugin_id, table_name)
SELECT 'media', 'media_references'
WHERE EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'media_references');
