-- Track markdown render engine version on moments so older rendered_html rows can be detected and re-rendered.
ALTER TABLE moments ADD COLUMN render_version INTEGER DEFAULT 0 NOT NULL;
CREATE INDEX IF NOT EXISTS moments_render_version_idx ON moments (render_version, id);
