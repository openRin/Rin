CREATE TABLE IF NOT EXISTS analytics_buckets (
  tier INTEGER NOT NULL,
  dimension INTEGER NOT NULL,
  bucket_ts INTEGER NOT NULL,
  metric INTEGER NOT NULL,
  dim_key TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tier, dimension, bucket_ts, metric, dim_key)
);
