import type { Request, Response, NextFunction } from "express";
import { getOctokitForUser, getGitHubCredential } from "../auth/github-oauth";
import { logger } from "../lib/logger";

export interface GitHubAuthRequest extends Request {
  octokit?: ReturnType<typeof getOctokitForUser>;
  user?: any;
}

/**
 * Middleware to inject user's GitHub Octokit instance into request
 * Requires the user to be authenticated first (use after isAuthenticated middleware)
 */
export async function withGitHubAuth(
  req: GitHubAuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user || !req.user.claims || !req.user.claims.sub) {
      res.status(401).json({
        error: "Unauthorized",
        message: "User not authenticated",
      });
      return;
    }

    const userId = req.user.claims.sub;
    const credential = await getGitHubCredential(userId);
    if (credential.status === "unavailable") {
      res.status(503).json({
        error: "GitHub authentication unavailable",
        message: "GitHub authentication is temporarily unavailable. Please try again.",
        retryable: true,
      });
      return;
    }
    if (credential.status !== "connected") {
      res.status(403).json({
        error: credential.status === "expired" ? "GitHub token expired" : "GitHub not connected",
        message: "Please connect your GitHub account",
        requiresAuth: true,
      });
      return;
    }

    const octokit = getOctokitForUser(credential.user);
    if (!octokit) {
      res.status(403).json({
        error: "GitHub authentication failed",
        message: "Unable to authenticate with GitHub. Please reconnect your account",
        requiresAuth: true,
      });
      return;
    }

    // Attach Octokit to request
    req.octokit = octokit;
    next();
  } catch (error) {
    logger.error("GitHub auth middleware error", error);
    res.status(500).json({
      error: "Internal server error",
      message: "Failed to authenticate with GitHub",
    });
  }
}
