-- Add optional password protection columns to entries.
ALTER TABLE entries ADD COLUMN password_hash TEXT;
ALTER TABLE entries ADD COLUMN password_hint TEXT;
