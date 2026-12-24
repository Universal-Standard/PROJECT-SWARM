import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type Express } from "express";
import request from "supertest";
import { ExecutionAlreadyRunningError } from "@shared/errors";

const { storage, orchestrator } = vi.hoisted(() => ({
  storage: {
    getWorkflowById: vi.fn(),
    getExecutionById: vi.fn(),
    updateExecutionStatusIfCurrent: vi.fn(),
    updateExecution: vi.fn(),
  },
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
vi.mock("../../lib/workflow-validator", () => ({
  workflowValidator: {},
  workflowExportSchema: {},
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

describe("Execution state HTTP contract", () => {
  let app: Express;

  beforeEach(async () => {
    vi.resetAllMocks();
    storage.getWorkflowById.mockResolvedValue({ id: "wf-1", userId: "user-1" });
    storage.getExecutionById.mockResolvedValue({
      id: "exec-1",
      workflowId: "wf-1",
      userId: "user-1",
      status: "running",
    });
    app = express();
    app.use(express.json());
    await registerRoutes(app);
  });

  it("returns an HTTP conflict for a duplicate start", async () => {
    orchestrator.executeWorkflow.mockRejectedValue(new ExecutionAlreadyRunningError("wf-1"));
    const response = await request(app)
      .post("/api/executions")
      .send({ workflowId: "wf-1", input: {} });
    expect(response.status).toBe(409);
    expect(response.body.error).toBe("Workflow wf-1 is already running");
  });

  it("rejects client changes to status without writing the execution", async () => {
    const response = await request(app)
      .patch("/api/executions/exec-1")
      .send({ status: "completed" });
    expect(response.status).toBe(400);
    expect(storage.updateExecutionStatusIfCurrent).not.toHaveBeenCalled();
    expect(storage.updateExecution).not.toHaveBeenCalled();
  });

  it("returns a conflict when an execution is not terminal", async () => {
    storage.updateExecutionStatusIfCurrent.mockResolvedValue(undefined);
    const response = await request(app)
      .patch("/api/executions/exec-1")
      .send({ output: { result: "new" } });
    expect(response.status).toBe(409);
    expect(storage.updateExecutionStatusIfCurrent).toHaveBeenCalledWith(
      "exec-1",
      ["completed", "error"],
      { output: { result: "new" } }
    );
    expect(storage.updateExecution).not.toHaveBeenCalled();
  });

  it("keeps terminal metadata editing available without changing status", async () => {
    storage.getExecutionById.mockResolvedValue({
      id: "exec-1",
      workflowId: "wf-1",
      userId: "user-1",
      status: "completed",
    });
    storage.updateExecutionStatusIfCurrent.mockResolvedValue({
      id: "exec-1",
      status: "completed",
      output: { result: "new" },
    });
    const response = await request(app)
      .patch("/api/executions/exec-1")
      .send({ output: { result: "new" } });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe("completed");
  });

  it("rejects a mismatched execution owner before an update", async () => {
    storage.getExecutionById.mockResolvedValue({
      id: "exec-1",
      workflowId: "wf-1",
      userId: "user-2",
      status: "completed",
    });
    const response = await request(app).patch("/api/executions/exec-1").send({ output: {} });
    expect(response.status).toBe(403);
    expect(storage.updateExecutionStatusIfCurrent).not.toHaveBeenCalled();
  });
});
