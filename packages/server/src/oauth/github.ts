import type { OAuthProfile, OAuthProvider } from "./provider.ts";

interface GitHubTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GitHubUserResponse {
  id: number;
  login: string;
  name?: string | null;
  email?: string | null;
  avatar_url?: string | null;
}

export class GitHubOAuthProvider implements OAuthProvider {
  readonly id = "github";

  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
  ) {}

  getAuthorizationUrl(redirectUri: string, state: string): string {
    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      scope: "read:user user:email",
      state,
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  async exchangeCodeForProfile(code: string, redirectUri: string): Promise<OAuthProfile> {
    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "Rin-Next/1.0",
      },
      body: JSON.stringify({
        client_id: this.clientId,
        client_secret: this.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenRes.ok) {
      throw new Error(`GitHub OAuth token exchange failed (${tokenRes.status})`);
    }

    const tokenData = (await tokenRes.json()) as GitHubTokenResponse;
    if (!tokenData.access_token) {
      throw new Error(tokenData.error_description || tokenData.error || "Missing GitHub token");
    }

    const userRes = await fetch("https://api.github.com/user", {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${tokenData.access_token}`,
        "User-Agent": "Rin-Next/1.0",
      },
    });

    if (!userRes.ok) {
      throw new Error(`GitHub user fetch failed (${userRes.status})`);
    }

    const user = (await userRes.json()) as GitHubUserResponse;
    return {
      providerUserId: String(user.id),
      username: user.login,
      displayName: user.name?.trim() || user.login,
      email: user.email ?? null,
      avatarUrl: user.avatar_url ?? null,
      accessToken: tokenData.access_token,
    };
  }
}
