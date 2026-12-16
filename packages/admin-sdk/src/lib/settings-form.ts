import type {
  AdminSettingsResponse,
  SupportedLocale,
  UpdateSiteSettingsInput,
} from "@openrin/contracts";

export interface SettingsFormState {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteFavicon: string;
  siteFooter: string;
  pageSize: number;
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  showUntranslatedInList: boolean;
  corsOriginsText: string;

  githubEnabled: boolean;
  githubClientId: string;
  githubClientSecret: string;
  hasGithubSecret: boolean;

  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessHost: string;
  s3AccessKeyId: string;
  s3ForcePathStyle: boolean;
  s3Folder: string;
  s3SecretKey: string;
  hasS3Secret: boolean;
  r2Bound: boolean;
  r2BindingName: string | null;

  aiApiUrl: string;
  aiModel: string;
  workersAiModel: string;
  aiPrompt: string;
  aiApiKey: string;
  hasAiKey: boolean;
  workersAiBound: boolean;
  workersAiBindingName: string | null;

  webhookUrl: string;
  webhookSecret: string;
  hasWebhookSecret: boolean;

  commentsRequireApproval: boolean;
  friendsAutoAccept: boolean;
  turnstileEnabled: boolean;
  turnstileSiteKey: string;
  turnstileSecretKey: string;
  hasTurnstileSecret: boolean;
}

export function createDefaultSettingsForm(): SettingsFormState {
  return {
    siteName: "",
    siteDescription: "",
    siteAvatar: "",
    siteFavicon: "",
    siteFooter: "",
    pageSize: 10,
    defaultLocale: "zh-CN",
    enabledLocales: ["zh-CN", "en"],
    showUntranslatedInList: true,
    corsOriginsText: "",

    githubEnabled: false,
    githubClientId: "",
    githubClientSecret: "",
    hasGithubSecret: false,

    s3Endpoint: "",
    s3Bucket: "",
    s3Region: "auto",
    s3AccessHost: "",
    s3AccessKeyId: "",
    s3ForcePathStyle: false,
    s3Folder: "",
    s3SecretKey: "",
    hasS3Secret: false,
    r2Bound: false,
    r2BindingName: null,

    aiApiUrl: "",
    aiModel: "",
    workersAiModel: "",
    aiPrompt: "",
    aiApiKey: "",
    hasAiKey: false,
    workersAiBound: false,
    workersAiBindingName: null,

    webhookUrl: "",
    webhookSecret: "",
    hasWebhookSecret: false,

    commentsRequireApproval: false,
    friendsAutoAccept: false,
    turnstileEnabled: false,
    turnstileSiteKey: "",
    turnstileSecretKey: "",
    hasTurnstileSecret: false,
  };
}

export function snapshotSettingsForm(form: SettingsFormState): string {
  return JSON.stringify({
    siteName: form.siteName,
    siteDescription: form.siteDescription,
    siteAvatar: form.siteAvatar,
    siteFavicon: form.siteFavicon,
    siteFooter: form.siteFooter,
    pageSize: form.pageSize,
    defaultLocale: form.defaultLocale,
    enabledLocales: form.enabledLocales,
    showUntranslatedInList: form.showUntranslatedInList,
    corsOriginsText: form.corsOriginsText,
    githubEnabled: form.githubEnabled,
    githubClientId: form.githubClientId,
    githubClientSecret: form.githubClientSecret,
    s3Endpoint: form.s3Endpoint,
    s3Bucket: form.s3Bucket,
    s3Region: form.s3Region,
    s3AccessHost: form.s3AccessHost,
    s3AccessKeyId: form.s3AccessKeyId,
    s3ForcePathStyle: form.s3ForcePathStyle,
    s3Folder: form.s3Folder,
    s3SecretKey: form.s3SecretKey,
    aiApiUrl: form.aiApiUrl,
    aiModel: form.aiModel,
    workersAiModel: form.workersAiModel,
    aiPrompt: form.aiPrompt,
    aiApiKey: form.aiApiKey,
    webhookUrl: form.webhookUrl,
    webhookSecret: form.webhookSecret,
    commentsRequireApproval: form.commentsRequireApproval,
    friendsAutoAccept: form.friendsAutoAccept,
    turnstileEnabled: form.turnstileEnabled,
    turnstileSiteKey: form.turnstileSiteKey,
    turnstileSecretKey: form.turnstileSecretKey,
  });
}

export function applySettingsToForm(form: SettingsFormState, s: AdminSettingsResponse): void {
  form.githubClientSecret = "";
  form.s3SecretKey = "";
  form.aiApiKey = "";
  form.webhookSecret = "";
  form.turnstileSecretKey = "";

  form.siteName = s.siteName;
  form.siteDescription = s.siteDescription;
  form.siteAvatar = s.siteAvatar;
  form.siteFavicon = s.siteFavicon ?? "";
  form.siteFooter = s.siteFooter ?? "";
  form.pageSize = s.pageSize;
  form.defaultLocale = s.i18n.defaultLocale;
  form.enabledLocales = [...s.i18n.enabledLocales];
  form.showUntranslatedInList = s.i18n.showUntranslatedInList;
  form.corsOriginsText = s.corsOrigins.join("\n");

  form.githubEnabled = s.oauth.github.enabled;
  form.githubClientId = s.oauth.github.clientId;
  form.hasGithubSecret = s.oauth.github.hasClientSecret;

  form.s3Endpoint = s.storage.s3Endpoint;
  form.s3Bucket = s.storage.s3Bucket;
  form.s3Region = s.storage.s3Region;
  form.s3AccessHost = s.storage.s3AccessHost;
  form.s3AccessKeyId = s.storage.s3AccessKeyId;
  form.s3ForcePathStyle = s.storage.s3ForcePathStyle;
  form.s3Folder = s.storage.s3Folder;
  form.hasS3Secret = s.storage.hasSecretKey;
  form.r2Bound = s.storage.r2Bound;
  form.r2BindingName = s.storage.r2BindingName;

  form.aiApiUrl = s.ai.apiUrl;
  form.aiModel = s.ai.model;
  form.workersAiModel = s.ai.workersAiModel ?? "";
  form.aiPrompt = s.ai.prompt;
  form.hasAiKey = s.ai.hasApiKey;
  form.workersAiBound = s.ai.workersAiBound;
  form.workersAiBindingName = s.ai.workersAiBindingName;

  form.webhookUrl = s.webhook.url;
  form.hasWebhookSecret = s.webhook.hasSecret;

  form.commentsRequireApproval = s.comments.requireApproval;
  form.friendsAutoAccept = s.friends.autoAccept;
  form.turnstileEnabled = s.turnstile.enabled;
  form.turnstileSiteKey = s.turnstile.siteKey;
  form.hasTurnstileSecret = s.turnstile.hasSecretKey;
}

export function buildSettingsUpdatePayload(form: SettingsFormState): UpdateSiteSettingsInput {
  const corsOrigins = form.corsOriginsText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return {
    siteName: form.siteName,
    siteDescription: form.siteDescription,
    siteAvatar: form.siteAvatar,
    siteFavicon: form.siteFavicon,
    siteFooter: form.siteFooter,
    pageSize: form.pageSize,
    i18n: {
      defaultLocale: form.defaultLocale,
      enabledLocales: form.enabledLocales,
      showUntranslatedInList: form.showUntranslatedInList,
    },
    corsOrigins,
    oauth: {
      github: {
        enabled: form.githubEnabled,
        clientId: form.githubClientId,
        clientSecret: form.githubClientSecret,
      },
    },
    storage: {
      s3Endpoint: form.s3Endpoint,
      s3Bucket: form.s3Bucket,
      s3Region: form.s3Region,
      s3AccessHost: form.s3AccessHost,
      s3AccessKeyId: form.s3AccessKeyId,
      s3ForcePathStyle: form.s3ForcePathStyle,
      s3Folder: form.s3Folder,
      s3SecretAccessKey: form.s3SecretKey,
    },
    ai: {
      apiUrl: form.aiApiUrl,
      model: form.aiModel,
      workersAiModel: form.workersAiModel,
      prompt: form.aiPrompt,
      apiKey: form.aiApiKey,
    },
    webhook: {
      url: form.webhookUrl,
      secret: form.webhookSecret,
    },
    comments: { requireApproval: form.commentsRequireApproval },
    friends: { autoAccept: form.friendsAutoAccept },
    turnstile: {
      enabled: form.turnstileEnabled,
      siteKey: form.turnstileSiteKey,
      secretKey: form.turnstileSecretKey,
    },
  };
}

export function commitSettingsSecrets(form: SettingsFormState): void {
  if (form.githubClientSecret) form.hasGithubSecret = true;
  if (form.s3SecretKey) form.hasS3Secret = true;
  if (form.aiApiKey) form.hasAiKey = true;
  if (form.webhookSecret) form.hasWebhookSecret = true;
  if (form.turnstileSecretKey) form.hasTurnstileSecret = true;
  form.githubClientSecret = "";
  form.s3SecretKey = "";
  form.aiApiKey = "";
  form.webhookSecret = "";
  form.turnstileSecretKey = "";
}
