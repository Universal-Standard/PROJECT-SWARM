import { Octokit } from "@octokit/rest";
import { encrypt, decrypt } from "./encryption";
import { storage } from "../storage";
import type { User } from "@shared/schema";
import { logger } from "../lib/logger";

/**
 * GitHub OAuth configuration
 */
const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID;
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET;
const GITHUB_REDIRECT_URI =
  process.env.GITHUB_REDIRECT_URI || "http://localhost:5000/api/auth/github/callback";

function getGitHubClientId(): string | undefined {
  return process.env.GITHUB_CLIENT_ID || GITHUB_CLIENT_ID;
}

function getGitHubClientSecret(): string | undefined {
  return process.env.GITHUB_CLIENT_SECRET || GITHUB_CLIENT_SECRET;
}

/**
 * Generate GitHub OAuth authorization URL
 * @param state CSRF protection state token
 * @returns Authorization URL
 */
export function getGitHubAuthUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: getGitHubClientId() || "",
    redirect_uri: GITHUB_REDIRECT_URI,
    scope: "repo,user:email,read:org",
    state,
  });

  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

/**
 * Exchange authorization code for access token
 * @param code Authorization code from GitHub
 * @returns Access token and metadata
 */
export async function exchangeCodeForToken(code: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
}> {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      client_id: getGitHubClientId(),
      client_secret: getGitHubClientSecret(),
      code,
      redirect_uri: GITHUB_REDIRECT_URI,
    }),
  });

  const data = await response.json();

  if (data.error) {
    throw new Error(`GitHub OAuth error: ${data.error_description || data.error}`);
  }

  const expiresAt =
    typeof data.expires_in === "number" && data.expires_in > 0
      ? new Date(Date.now() + data.expires_in * 1000)
      : undefined;

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt,
  };
}

/**
 * Store GitHub tokens for a user (encrypted)
 * @param userId User ID
 * @param accessToken GitHub access token
 * @param refreshToken Optional refresh token
 * @param expiresAt Token expiry date
 */
export async function storeGitHubTokens(
  userId: string,
  accessToken: string,
  refreshToken?: string,
  expiresAt?: Date
): Promise<void> {
  const encryptedAccessToken = encrypt(accessToken);
  const encryptedRefreshToken = refreshToken ? encrypt(refreshToken) : null;

  await storage.updateUser(userId, {
    githubAccessToken: encryptedAccessToken,
    githubRefreshToken: encryptedRefreshToken,
    githubTokenExpiry: expiresAt || null,
  });
}

/**
 * Get decrypted GitHub token for a user
 * @param user User object
 * @returns Decrypted access token or null
 */
export function getGitHubToken(user: User): string | null {
  if (!user.githubAccessToken) {
    return null;
  }

  try {
    return decrypt(user.githubAccessToken);
  } catch (error) {
    logger.error("Error decrypting GitHub token", error);
    return null;
  }
}

/**
 * Check if user's GitHub token is expired
 * @param user User object
 * @returns true if expired or no token
 */
export function isGitHubTokenExpired(user: User): boolean {
  if (!user.githubAccessToken) {
    return true;
  }

  // Non-expiring tokens are considered valid when present.
  if (!user.githubTokenExpiry) {
    return false;
  }

  const expiry = new Date(user.githubTokenExpiry).getTime();
  return !Number.isFinite(expiry) || expiry <= Date.now();
}

/**
 * Clear credentials under the same database lock used for refresh, before
 * attempting provider revocation. A late refresh cannot restore disconnected data.
 */
export async function revokeGitHubToken(userId: string): Promise<void> {
  const accessToken = await storage.withGitHubCredentialLock(userId, async (user, update) => {
    if (!user) return null;
    const token = getGitHubToken(user);
    await update({
      githubAccessToken: null,
      githubRefreshToken: null,
      githubTokenExpiry: null,
    });
    return token;
  });
  const clientId = getGitHubClientId();
  const clientSecret = getGitHubClientSecret();
  if (!accessToken || !clientId || !clientSecret) return;

  try {
    const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const response = await fetch(`https://api.github.com/applications/${clientId}/token`, {
      method: "DELETE",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ access_token: accessToken }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) logger.warn("GitHub provider revocation did not succeed");
  } catch {
    logger.warn("GitHub provider revocation unavailable; local credentials remain cleared");
  }
}

type RefreshedToken = {
  accessToken: string;
  refreshToken: string;
  expiresAt?: Date;
};
type RefreshResult =
  | { status: "refreshed"; token: RefreshedToken }
  | { status: "expired" | "unavailable" };

/** No credential is cleared on a failed upstream request. */
async function requestGitHubTokenRefresh(user: User): Promise<RefreshResult> {
  if (!user.githubRefreshToken) return { status: "expired" };

  let refreshToken: string;
  try {
    refreshToken = decrypt(user.githubRefreshToken);
  } catch {
    logger.warn("Unable to decrypt GitHub refresh token");
    return { status: "unavailable" };
  }
  if (!refreshToken) return { status: "unavailable" };

  const clientId = getGitHubClientId();
  const clientSecret = getGitHubClientSecret();
  if (!clientId || !clientSecret) return { status: "unavailable" };

  try {
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
      signal: AbortSignal.timeout(10_000),
    });

    // Throttling or upstream failures must never be mistaken for an invalid token.
    if (response.status === 429 || response.status >= 500) {
      return { status: "unavailable" };
    }
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object") return { status: "unavailable" };
    const data = payload as Record<string, unknown>;
    if (data.error === "bad_refresh_token" || data.error === "invalid_grant") {
      return { status: "expired" };
    }
    if (!response.ok || data.error || typeof data.access_token !== "string" || !data.access_token) {
      return { status: "unavailable" };
    }

    const expiresAt =
      typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
        ? new Date(Date.now() + data.expires_in * 1000)
        : undefined;
    // A previously expiring token must not become indefinitely valid because
    // an upstream response omitted its expiry metadata.
    if (user.githubTokenExpiry && (!expiresAt || !Number.isFinite(expiresAt.getTime()))) {
      return { status: "unavailable" };
    }
    return {
      status: "refreshed",
      token: {
        accessToken: data.access_token,
        refreshToken:
          typeof data.refresh_token === "string" && data.refresh_token
            ? data.refresh_token
            : refreshToken,
        expiresAt,
      },
    };
  } catch {
    logger.warn("GitHub token refresh unavailable");
    return { status: "unavailable" };
  }
}

/** Low-level exchange retained for callers/tests; use getGitHubCredential for persisted rotation. */
export async function refreshGitHubToken(user: User): Promise<RefreshedToken | null> {
  const result = await requestGitHubTokenRefresh(user);
  return result.status === "refreshed" ? result.token : null;
}

export type GitHubCredential =
  | { status: "connected"; user: User }
  | { status: "disconnected" | "expired" | "unavailable" };

/**
 * Resolve a usable per-user credential. Expired tokens are rotated only while
 * holding the user's PostgreSQL row lock; the winner commits before a second
 * request re-reads the row. Never use a stale/undecryptable token.
 */
export async function getGitHubCredential(userId: string): Promise<GitHubCredential> {
  const classify = (user: User | undefined): GitHubCredential => {
    if (!user?.githubAccessToken) return { status: "disconnected" };
    if (isGitHubTokenExpired(user)) return { status: "expired" };
    if (!getGitHubToken(user)) return { status: "unavailable" };
    return { status: "connected", user };
  };
  const initial = classify(await storage.getUser(userId));
  if (initial.status !== "expired") return initial;

  return storage.withGitHubCredentialLock<GitHubCredential>(userId, async (user, update) => {
    const current = classify(user);
    if (current.status !== "expired" || !user) return current;
    const refreshed = await requestGitHubTokenRefresh(user);
    if (refreshed.status !== "refreshed") return { status: refreshed.status };
    const token = refreshed.token;
    const saved = await update({
      githubAccessToken: encrypt(token.accessToken),
      githubRefreshToken: encrypt(token.refreshToken),
      githubTokenExpiry: token.expiresAt ?? null,
    });
    return classify(saved);
  });
}

/**
 * Get Octokit instance for a user
 * @param user User object
 * @returns Octokit instance or null if no valid token
 */
export function getOctokitForUser(user: User): Octokit | null {
  const token = getGitHubToken(user);

  if (!token || isGitHubTokenExpired(user)) {
    return null;
  }

  return new Octokit({
    auth: token,
  });
}

/**
 * Verify GitHub token is valid by making a test API call
 * @param token GitHub access token
 * @returns true if token is valid
 */
export async function verifyGitHubToken(token: string): Promise<boolean> {
  try {
    const octokit = new Octokit({ auth: token });
    await octokit.users.getAuthenticated();
    return true;
  } catch (error) {
    return false;
  }
}
