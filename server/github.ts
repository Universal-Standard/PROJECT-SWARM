import type { Octokit } from "@octokit/rest";
import { getGitHubCredential, getOctokitForUser } from "./auth/github-oauth";

export async function getGitHubClient(userId: string): Promise<Octokit> {
  const credential = await getGitHubCredential(userId);
  if (credential.status === "unavailable") {
    throw new Error("GitHub authentication temporarily unavailable. Please try again.");
  }
  if (credential.status !== "connected") {
    throw new Error("GitHub not connected for this user. Reconnect GitHub account.");
  }
  const octokit = getOctokitForUser(credential.user);
  if (!octokit) throw new Error("GitHub token unavailable for this user");
  return octokit;
}

export async function isGitHubConnected(userId: string): Promise<boolean> {
  try {
    await getGitHubClient(userId);
    return true;
  } catch {
    return false;
  }
}
