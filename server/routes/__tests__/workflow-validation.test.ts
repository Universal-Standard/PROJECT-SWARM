import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Express } from "express";
import request from "supertest";
import { WorkflowValidationError } from "@shared/errors";
const { storage, orchestrator } = vi.hoisted(() => ({
  storage: { getWorkflowById: vi.fn(), getAgentsByWorkflowId: vi.fn() },
  orchestrator: { executeWorkflow: vi.fn() },
}));
vi.mock("../../storage", () => ({ storage }));
vi.mock("../../ai/orchestrator", () => ({ orchestrator }));
vi.mock("../../replitAuth", () => ({
  setupAuth: vi.fn(),
  isAuthenticated: (req: any, _res: any, next: any) => {
    req.user = { claims: { sub: "user-1" } };
    next();
  },
}));
vi.mock("../../webhooks", () => ({ webhookHandler: {} }));
vi.mock("../../auth/github-oauth", () => ({}));
vi.mock("../../auth/encryption", () => ({}));
vi.mock("../../middleware/github-auth", () => ({
  withGitHubAuth: (_req: any, _res: any, next: any) => next(),
}));
vi.mock("../../middleware/rate-limiter", () => ({
  executionRateLimiter: (_req: any, _res: any, next: any) => next(),
}));
vi.mock("../../lib/workflow-version", () => ({ versionManager: {} }));
vi.mock("../../lib/scheduler", () => ({ scheduler: {} }));
vi.mock("../../lib/webhooks", () => ({ webhookManager: {} }));
vi.mock("../../lib/cost-tracker", () => ({ costTracker: {} }));
vi.mock("../../lib/workflow-exporter", () => ({ workflowExporter: {} }));
vi.mock("../../lib/workflow-importer", () => ({ workflowImporter: {} }));

import { registerRoutes } from "../../routes";

describe("Workflow validation HTTP contract", () => {
  let app: Express;
  beforeEach(async () => {
    vi.resetAllMocks();
    storage.getWorkflowById.mockResolvedValue({
      id: "wf-1",
      userId: "user-1",
      nodes: [
        {
          id: "n",
          type: "agent",
          position: { x: 0, y: 0 },
          data: { role: "Coder", provider: "openai", model: "gpt-4o" },
        },
      ],
      edges: [],
    });
    storage.getAgentsByWorkflowId.mockResolvedValue([
      {
        id: "a",
        nodeId: "n",
        workflowId: "wf-1",
        name: "Coder",
        role: "Coder",
        provider: "openai",
        model: "gpt-4o",
      },
    ]);
    app = express();
    app.use(express.json());
    await registerRoutes(app);
  });

  it("loads persisted configurations and validates a real workflow", async () => {
    const response = await request(app).post("/api/workflows/wf-1/validate");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ valid: true, errors: [] });
    expect(storage.getAgentsByWorkflowId).toHaveBeenCalledWith("wf-1");
  });

  it("reports missing configurations when the persisted list is empty", async () => {
    storage.getAgentsByWorkflowId.mockResolvedValue([]);
    const response = await request(app).post("/api/workflows/wf-1/validate");
    expect(response.status).toBe(200);
    expect(response.body.valid).toBe(false);
    expect(response.body.errors[0].code).toBe("MISSING_AGENT_CONFIGURATION");
  });

  it("checks owner before loading configurations", async () => {
    storage.getWorkflowById.mockResolvedValue({ id: "wf-1", userId: "other" });
    const response = await request(app).post("/api/workflows/wf-1/validate");
    expect(response.status).toBe(403);
    expect(storage.getAgentsByWorkflowId).not.toHaveBeenCalled();
  });

  it("returns structured details for an invalid execution", async () => {
    const details = [{ field: "nodes", code: "EMPTY_WORKFLOW", message: "No nodes" }];
    orchestrator.executeWorkflow.mockRejectedValue(new WorkflowValidationError(details));
    const response = await request(app)
      .post("/api/executions")
      .send({ workflowId: "wf-1", input: {} });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "Workflow validation failed", details });
  });
});
