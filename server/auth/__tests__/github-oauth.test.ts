import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@shared/schema";
import { encrypt, decrypt } from "../encryption";
import { storage } from "../../storage";

process.env.GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || "test-client-id";
process.env.GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || "test-client-secret";

import {
  exchangeCodeForToken,
  getGitHubCredential,
  isGitHubTokenExpired,
  refreshGitHubToken,
  revokeGitHubToken,
} from "../github-oauth";

function createUser(overrides: Partial<User>): User {
  return {
    id: "user-1",
    email: "user@example.com",
    firstName: null,
    lastName: null,
    profileImageUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    githubAccessToken: null,
    githubRefreshToken: null,
    githubTokenExpiry: null,
    openaiApiKey: null,
    anthropicApiKey: null,
    geminiApiKey: null,
    defaultProvider: "openai",
    defaultModel: null,
    theme: "system",
    emailNotifications: true,
    inAppNotifications: true,
    executionTimeout: 300,
    autoSaveInterval: 30,
    replitId: null,
    username: null,
    avatarUrl: null,
    ...overrides,
  };
}

describe("github-oauth token lifecycle", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats non-expiring tokens as valid", () => {
    const user = createUser({
      githubAccessToken: encrypt("access-token"),
      githubTokenExpiry: null,
    });

    expect(isGitHubTokenExpired(user)).toBe(false);
  });

  it("marks expired tokens as expired", () => {
    const user = createUser({
      githubAccessToken: encrypt("access-token"),
      githubTokenExpiry: new Date(Date.now() - 60_000),
    });

    expect(isGitHubTokenExpired(user)).toBe(true);
  });

  it("reads OAuth expiry from exchange response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        json: async () => ({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
          expires_in: 3600,
        }),
      })
    );

    const token = await exchangeCodeForToken("code-123");

    expect(token.accessToken).toBe("new-access-token");
    expect(token.refreshToken).toBe("new-refresh-token");
    expect(token.expiresAt).toBeInstanceOf(Date);
  });

  it("returns null when refresh token is missing", async () => {
    const refreshed = await refreshGitHubToken(createUser({}));
    expect(refreshed).toBeNull();
  });

  it("refreshes token using encrypted refresh token", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: "refreshed-access-token",
        refresh_token: "rotated-refresh-token",
        expires_in: 7200,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const refreshed = await refreshGitHubToken(
      createUser({
        githubRefreshToken: encrypt("existing-refresh-token"),
      })
    );

    expect(refreshed?.accessToken).toBe("refreshed-access-token");
    expect(refreshed?.refreshToken).toBe("rotated-refresh-token");
    expect(refreshed?.expiresAt).toBeInstanceOf(Date);

    const [, request] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(request.body as string);
    expect(body.grant_type).toBe("refresh_token");
    expect(body.refresh_token).toBe("existing-refresh-token");
  });

  it("returns null on non-JSON refresh response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => {
          throw new Error("invalid json");
        },
      })
    );

    const refreshed = await refreshGitHubToken(
      createUser({
        githubRefreshToken: encrypt("existing-refresh-token"),
      })
    );

    expect(refreshed).toBeNull();
  });

  it("preserves existing refresh token when provider does not rotate it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          access_token: "refreshed-access-token",
          expires_in: 7200,
        }),
      })
    );

    const refreshed = await refreshGitHubToken(
      createUser({
        githubRefreshToken: encrypt("existing-refresh-token"),
      })
    );

    expect(refreshed?.accessToken).toBe("refreshed-access-token");
    expect(refreshed?.refreshToken).toBe("existing-refresh-token");
  });
});

describe("database-coordinated GitHub credentials", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function fakeLockedStorage() {
    let current = createUser({
      githubAccessToken: encrypt("old-access-token"),
      githubRefreshToken: encrypt("old-refresh-token"),
      githubTokenExpiry: new Date(Date.now() - 60_000),
    });
    let tail = Promise.resolve();
    let writes = 0;
    vi.spyOn(storage, "getUser").mockImplementation(async () => current);
    const withLock: typeof storage.withGitHubCredentialLock = async (_id, operation) => {
      const queued = tail.then(() =>
        operation(current, async (patch) => {
          current = { ...current, ...patch };
          writes += 1;
          return current;
        })
      );
      tail = queued.then(
        () => undefined,
        () => undefined
      );
      return queued;
    };
    vi.spyOn(storage, "withGitHubCredentialLock").mockImplementation(withLock);
    return { read: () => current, writes: () => writes };
  }

  function refreshResponse() {
    return new Response(
      JSON.stringify({
        access_token: "fresh-access-token",
        refresh_token: "fresh-refresh-token",
        expires_in: 3600,
      }),
      { status: 200 }
    );
  }

  it("serializes concurrent refreshes and persists the winning rotated token once", async () => {
    const db = fakeLockedStorage();
    const fetchMock = vi.fn().mockImplementation(async () => refreshResponse());
    vi.stubGlobal("fetch", fetchMock);
    const credentials = await Promise.all([
      getGitHubCredential("user-1"),
      getGitHubCredential("user-1"),
    ]);
    expect(credentials.map((result) => result.status)).toEqual(["connected", "connected"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.writes()).toBe(1);
    expect(decrypt(db.read().githubRefreshToken!)).toBe("fresh-refresh-token");
  });

  it("does not clear credentials on provider throttling or outage", async () => {
    const db = fakeLockedStorage();
    const original = db.read();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        new Response(JSON.stringify({ error: "bad_refresh_token" }), { status: 503 })
      )
    );
    expect(await getGitHubCredential("user-1")).toEqual({ status: "unavailable" });
    expect(db.writes()).toBe(0);
    expect(db.read()).toEqual(original);
  });

  it("fails closed for an expired refresh grant without deleting stored data", async () => {
    const db = fakeLockedStorage();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        new Response(JSON.stringify({ error: "bad_refresh_token" }), { status: 400 })
      )
    );
    expect(await getGitHubCredential("user-1")).toEqual({ status: "expired" });
    expect(db.writes()).toBe(0);
  });

  it("clears credentials on explicit disconnect without later refresh resurrection", async () => {
    const db = fakeLockedStorage();
    let providerStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      providerStarted = resolve;
    });
    let finishRefresh!: (response: Response) => void;
    const providerResponse = new Promise<Response>((resolve) => {
      finishRefresh = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() => {
        providerStarted();
        return providerResponse;
      })
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    const refresh = getGitHubCredential("user-1");
    await started;
    const disconnect = revokeGitHubToken("user-1");
    finishRefresh(refreshResponse());
    await Promise.all([refresh, disconnect]);

    expect(db.read().githubAccessToken).toBeNull();
    expect(db.read().githubRefreshToken).toBeNull();
    expect(await getGitHubCredential("user-1")).toEqual({ status: "disconnected" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
