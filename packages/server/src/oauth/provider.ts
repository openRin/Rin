export interface OAuthProfile {
  providerUserId: string;
  username: string;
  displayName: string;
  email: string | null;
  avatarUrl: string | null;
  accessToken: string;
}

export interface OAuthProvider {
  readonly id: string;
  getAuthorizationUrl(redirectUri: string, state: string): string;
  exchangeCodeForProfile(code: string, redirectUri: string): Promise<OAuthProfile>;
}
