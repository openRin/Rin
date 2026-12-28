import "@openrin/db";

declare module "@openrin/db" {
  interface DbTables {
    entries: {
      id: number;
      slug: string;
      type: string;
      status: string;
      author_id: number;
      cover_image: string | null;
      pinned: number;
      pinned_at?: string | null;
      listed: number;
      allow_raw_html?: number;
      password_hash: string | null;
      password_hint: string | null;
      published_at: string | null;
      category_id?: number | null;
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
    entry_embeds: {
      entry_id: number;
      embed_type: string;
      embed_key: string;
    };
    categories: {
      id: number;
      slug: string;
      name: string;
      description: string;
      parent_id: number | null;
      sort_order: number;
      created_at: string;
      updated_at: string;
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
    comment_images: {
      id: string;
      comment_id: number;
      entry_id: number;
      sort_order: number;
      mime_type: string;
      size_bytes: number;
      width: number;
      height: number;
      data_base64: string;
      created_at: string;
    };
    moments: {
      id: number;
      author_id: number;
      content_md: string;
      rendered_html: string;
      media_json: string;
      translations_json: string;
      render_version?: number;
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
      rank_key: string;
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
      blurhash?: string | null;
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
    analytics_buckets: {
      tier: number;
      dimension: number;
      bucket_ts: number;
      metric: number;
      dim_key: string;
      count: number;
    };
    analytics_events: {
      id: number;
      ts: number;
      metric: number;
      path: string;
      region: string;
      ip: string;
      referer: string;
    };
    analytics_dict: {
      id: number;
      dim: number;
      val: string;
    };
    analytics_rollups: {
      tier: number;
      bucket_ts: number;
      visits: number;
      comments: number;
      payload: Uint8Array | ArrayBuffer | number[];
    };
  }
}
