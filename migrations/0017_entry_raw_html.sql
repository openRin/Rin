-- Add admin-only opt-in raw HTML mode flag to entries (0 = strict HTML sanitization, 1 = admin raw HTML).
ALTER TABLE entries ADD COLUMN allow_raw_html INTEGER DEFAULT 0 NOT NULL;
