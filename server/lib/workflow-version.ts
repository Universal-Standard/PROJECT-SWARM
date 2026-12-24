import { db } from "../db";
import { workflowVersions, workflows, agents, type WorkflowVersion } from "@shared/schema";
import { eq, desc, and, sql } from "drizzle-orm";
import type { WorkflowNode, WorkflowEdge } from "../types/workflow";
import { logger } from "./logger";

interface AgentData {
  id: string;
  name: string;
  role: string;
  description: string | null;
  provider: string;
  model: string;
  systemPrompt: string | null;
  temperature: number | null;
  maxTokens: number | null;
  capabilities: unknown;
  nodeId: string;
  position: unknown;
}

interface WorkflowData {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  agents: AgentData[];
  name: string;
  description: string | null;
}

export class WorkflowVersionNotFoundError extends Error {
  constructor(message = "Version not found") {
    super(message);
    this.name = "WorkflowVersionNotFoundError";
  }
}

export class WorkflowVersionManager {
  /**
   * Create a new version of a workflow
   */
  async createVersion(
    workflowId: string,
    userId: string,
    commitMessage?: string
  ): Promise<WorkflowVersion> {
    return db.transaction(async (tx) => {
      const lock = await tx.execute(
        sql`SELECT id FROM workflows WHERE id = ${workflowId} FOR UPDATE`
      );
      if (lock.rows.length === 0) throw new Error("Workflow not found");

      // Get current workflow data
      const workflow = await tx.query.workflows.findFirst({
        where: eq(workflows.id, workflowId),
      });

      if (!workflow) {
        throw new Error("Workflow not found");
      }

      // Get workflow agents
      const workflowAgents = await tx.query.agents.findMany({
        where: eq(agents.workflowId, workflowId),
      });

      // Get latest version number
      const latestVersions = await tx.query.workflowVersions.findMany({
        where: eq(workflowVersions.workflowId, workflowId),
        orderBy: [desc(workflowVersions.version)],
        limit: 1,
      });

      const latestVersion = latestVersions[0];
      const newVersionNumber = (latestVersion?.version || 0) + 1;

      // Prepare workflow data
      const workflowData: WorkflowData = {
        nodes: workflow.nodes as WorkflowNode[],
        edges: workflow.edges as WorkflowEdge[],
        agents: workflowAgents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          role: agent.role,
          description: agent.description,
          provider: agent.provider,
          model: agent.model,
          systemPrompt: agent.systemPrompt,
          temperature: agent.temperature,
          maxTokens: agent.maxTokens,
          capabilities: agent.capabilities,
          nodeId: agent.nodeId,
          position: agent.position,
        })),
        name: workflow.name,
        description: workflow.description,
      };

      // Create version
      const [version] = await tx
        .insert(workflowVersions)
        .values({
          workflowId,
          userId,
          version: newVersionNumber,
          commitMessage: commitMessage || `Version ${newVersionNumber}`,
          parentVersionId: latestVersion?.id ?? null,
          executionCount: 0,
          successCount: 0,
          successRate: 0,
          avgDuration: 0,
          totalDuration: 0,
          data: workflowData as unknown,
        })
        .returning();

      return version;
    });
  }

  /**
   * Get all versions for a workflow
   */
  async getVersions(workflowId: string): Promise<WorkflowVersion[]> {
    return await db.query.workflowVersions.findMany({
      where: eq(workflowVersions.workflowId, workflowId),
      orderBy: [desc(workflowVersions.version)],
    });
  }

  /**
   * Get a specific version
   */
  async getVersion(versionId: string): Promise<WorkflowVersion | undefined> {
    return db.query.workflowVersions.findFirst({
      where: eq(workflowVersions.id, versionId),
    });
  }

  /** Look up a snapshot within an already authorized workflow. */
  async getScopedVersion(
    workflowId: string,
    versionId: string
  ): Promise<WorkflowVersion | undefined> {
    const version = await db.query.workflowVersions.findFirst({
      where: and(eq(workflowVersions.id, versionId), eq(workflowVersions.workflowId, workflowId)),
    });
    return version?.workflowId === workflowId ? version : undefined;
  }

  /**
   * Restore workflow to a specific version
   */
  async restoreVersion(workflowId: string, versionId: string, userId: string): Promise<void> {
    const version = await this.getVersion(versionId);
    if (!version) {
      throw new Error("Version not found");
    }

    if (version.workflowId !== workflowId) {
      throw new Error("Version does not belong to this workflow");
    }

    const workflowData = version.data as WorkflowData;

    // Update workflow
    await db
      .update(workflows)
      .set({
        nodes: workflowData.nodes as unknown,
        edges: workflowData.edges as unknown,
        name: workflowData.name,
        description: workflowData.description,
        updatedAt: new Date(),
      })
      .where(eq(workflows.id, workflowId));

    // Delete existing agents
    await db.delete(agents).where(eq(agents.workflowId, workflowId));

    // Recreate agents from version data
    if (workflowData.agents && workflowData.agents.length > 0) {
      for (const agentData of workflowData.agents) {
        await db.insert(agents).values({
          workflowId,
          name: agentData.name,
          role: agentData.role,
          description: agentData.description,
          provider: agentData.provider,
          model: agentData.model,
          systemPrompt: agentData.systemPrompt,
          temperature: agentData.temperature,
          maxTokens: agentData.maxTokens,
          capabilities: agentData.capabilities || [],
          nodeId: agentData.nodeId,
          position: agentData.position,
        });
      }
    }

    // Create a new version marking the restoration
    await this.createVersion(workflowId, userId, `Restored from version ${version.version}`);
  }

  /**
   * Compare two versions and return differences
   */
  async compareVersions(
    workflowId: string,
    versionId1: string,
    versionId2: string
  ): Promise<{
    version1: WorkflowVersion;
    version2: WorkflowVersion;
    diff: {
      nodesAdded: number;
      nodesRemoved: number;
      nodesModified: number;
      edgesAdded: number;
      edgesRemoved: number;
      agentsAdded: number;
      agentsRemoved: number;
      agentsModified: number;
    };
  }> {
    const version1 = await this.getScopedVersion(workflowId, versionId1);
    const version2 = await this.getScopedVersion(workflowId, versionId2);

    if (!version1 || !version2) {
      throw new WorkflowVersionNotFoundError("One or both versions not found");
    }

    const data1 = version1.data as WorkflowData;
    const data2 = version2.data as WorkflowData;
    const agents1 = data1.agents || [];
    const agents2 = data2.agents || [];

    // Calculate differences
    const nodes1Ids = new Set(data1.nodes.map((n) => n.id));
    const nodes2Ids = new Set(data2.nodes.map((n) => n.id));

    const nodesAdded = data2.nodes.filter((n) => !nodes1Ids.has(n.id)).length;
    const nodesRemoved = data1.nodes.filter((n) => !nodes2Ids.has(n.id)).length;
    const nodesModified = data2.nodes.filter((n) => {
      if (!nodes1Ids.has(n.id)) return false;
      const oldNode = data1.nodes.find((on) => on.id === n.id);
      return JSON.stringify(oldNode) !== JSON.stringify(n);
    }).length;

    const edges1Ids = new Set(data1.edges.map((e) => e.id));
    const edges2Ids = new Set(data2.edges.map((e) => e.id));

    const edgesAdded = data2.edges.filter((e) => !edges1Ids.has(e.id)).length;
    const edgesRemoved = data1.edges.filter((e) => !edges2Ids.has(e.id)).length;

    const agents1Ids = new Set(agents1.map((a) => a.id));
    const agents2Ids = new Set(agents2.map((a) => a.id));

    const agentsAdded = agents2.filter((a) => !agents1Ids.has(a.id)).length;
    const agentsRemoved = agents1.filter((a) => !agents2Ids.has(a.id)).length;
    const agentsModified = agents2.filter((a) => {
      if (!agents1Ids.has(a.id)) return false;
      const oldAgent = agents1.find((oa) => oa.id === a.id);
      return JSON.stringify(oldAgent) !== JSON.stringify(a);
    }).length;

    return {
      version1,
      version2,
      diff: {
        nodesAdded,
        nodesRemoved,
        nodesModified,
        edgesAdded,
        edgesRemoved,
        agentsAdded,
        agentsRemoved,
        agentsModified,
      },
    };
  }

  /**
   * Tag a version (e.g., "production", "v1.0", "stable") without modifying the immutable commit message
   */
  async tagVersion(versionId: string, tag: string | null): Promise<void> {
    const version = await this.getVersion(versionId);
    if (!version) throw new Error("Version not found");
    await db
      .update(workflowVersions)
      .set({ tag: tag?.trim() || null })
      .where(eq(workflowVersions.id, versionId));
  }

  /**
   * Persist statistics for the latest version of a workflow, matching existing
   * orchestrator call sites. Exact executed-snapshot attribution requires an
   * execution-level version binding and is not provided by this API.
   */
  async updateVersionStats(workflowId: string, success: boolean, duration: number): Promise<void> {
    if (!Number.isFinite(duration) || duration < 0) {
      throw new Error("Execution duration must be finite and non-negative");
    }
    await db.transaction(async (tx) => {
      const result = await tx.execute(sql`
        SELECT id, execution_count, success_count, total_duration
        FROM workflow_versions
        WHERE workflow_id = ${workflowId}
        ORDER BY version DESC
        LIMIT 1
        FOR UPDATE
      `);
      const current = result.rows[0] as
        | {
            id: string;
            execution_count: number | string | null;
            success_count: number | string | null;
            total_duration: number | string | null;
          }
        | undefined;
      if (!current) {
        logger.debug("Skipping version stats update because no version was found", { workflowId });
        return;
      }
      const executionCount = Number(current.execution_count ?? 0) + 1;
      const successCount = Number(current.success_count ?? 0) + (success ? 1 : 0);
      const totalDuration = Number(current.total_duration ?? 0) + Math.round(duration);
      await tx
        .update(workflowVersions)
        .set({
          executionCount,
          successCount,
          totalDuration,
          successRate: Math.round((successCount / executionCount) * 100),
          avgDuration: Math.round(totalDuration / executionCount),
        })
        .where(eq(workflowVersions.id, current.id));
    });
  }

  /**
   * Export a version as standalone workflow data
   */
  async exportVersion(versionId: string): Promise<WorkflowData> {
    const version = await this.getVersion(versionId);
    if (!version) {
      throw new Error("Version not found");
    }

    return version.data as WorkflowData;
  }
}

export const versionManager = new WorkflowVersionManager();
