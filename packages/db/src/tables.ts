export interface DbTables {
  users: {
    id: number;
    username: string;
    display_name: string;
    email: string | null;
    avatar_url: string | null;
    password_hash: string | null;
    role: string;
    status: string;
    created_at: string;
    updated_at: string;
  };
  oauth_accounts: {
    id: number;
    user_id: number;
    provider: string;
    provider_user_id: string;
    access_token_enc: string | null;
    created_at: string;
  };
  sessions: {
    id: string;
    user_id: number;
    token_hash: string;
    refresh_token_hash: string | null;
    mode: string;
    user_agent: string;
    ip_address: string;
    expires_at: string;
    revoked_at: string | null;
    created_at: string;
  };
  api_tokens: {
    id: number;
    user_id: number;
    name: string;
    token_hash: string;
    prefix: string;
    scopes_json: string;
    last_used_at: string | null;
    expires_at: string | null;
    created_at: string;
  };
  entries: {
    id: number;
    slug: string;
    type: string;
    status: string;
    author_id: number;
    cover_image: string | null;
    pinned: number;
    listed: number;
    published_at: string | null;
    created_at: string;
    updated_at: string;
  };
  entry_translations: {
    id: number;
    entry_id: number;
    locale: string;
    title: string;
    summary: string;
    ai_summary: string | null;
    content_md: string;
    rendered_html: string;
    toc_json: string;
    features_json: string;
    render_version: number;
    render_mode: string;
    plain_text: string;
    sort_order: number;
    updated_at: string;
  };
  tags: {
    id: number;
    slug: string;
    name: string;
    created_at: string;
  };
  entry_tags: {
    entry_id: number;
    tag_id: number;
    created_at: string;
  };
  comments: {
    id: number;
    entry_id: number;
    user_id: number | null;
    parent_id: number | null;
    guest_name: string;
    guest_email: string;
    guest_website: string;
    content: string;
    status: string;
    created_at: string;
    updated_at: string;
  };
  moments: {
    id: number;
    author_id: number;
    content_md: string;
    rendered_html: string;
    media_json: string;
    translations_json: string;
    created_at: string;
    updated_at: string;
  };
  friends: {
    id: number;
    name: string;
    description: string;
    avatar_url: string;
    site_url: string;
    rss_url: string | null;
    user_id: number | null;
    status: string;
    health_status: string;
    last_checked_at: string | null;
    sort_order: number;
    created_at: string;
    updated_at: string;
  };
  entry_stats: {
    entry_id: number;
    pv: number;
    hll_data: string;
    updated_at: string;
  };
  media_assets: {
    id: number;
    key: string;
    url: string;
    mime_type: string;
    size_bytes: number;
    width: number | null;
    height: number | null;
    storage_backend: string;
    uploader_id: number | null;
    created_at: string;
  };
  media_variants: {
    id: number;
    asset_id: number;
    preset: string;
    width: number;
    height: number;
    key: string;
    url: string;
    mime_type: string;
    size_bytes: number;
    created_at: string;
  };
  media_references: {
    media_key: string;
    ref_kind: string;
    ref_id: number;
    ref_label: string;
  };
  site_settings: {
    key: string;
    value_json: string;
    is_public: number;
    updated_at: string;
  };
  analytics_buckets: {
    tier: number;
    dimension: number;
    bucket_ts: number;
    metric: number;
    dim_key: string;
    count: number;
  };
}

export type TableName = keyof DbTables;
export type TableRow<T extends TableName> = DbTables[T];
