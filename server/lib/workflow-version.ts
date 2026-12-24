import { db } from "../db";
import { workflowVersions, workflows, agents, type WorkflowVersion } from "@shared/schema";
import { eq, desc, and, sql } from "drizzle-orm";
import type { WorkflowNode, WorkflowEdge } from "../types/workflow";
import { logger } from "./logger";
import { z } from "zod/v4";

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
  topP: number | null;
  frequencyPenalty: number | null;
  presencePenalty: number | null;
  stopSequences: unknown;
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

export class WorkflowRestoreConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowRestoreConflictError";
  }
}

const positionSchema = z.looseObject({ x: z.number(), y: z.number() });
const restoreSnapshotSchema = z.looseObject({
  name: z.string(),
  description: z.string().nullable(),
  nodes: z.array(
    z.looseObject({
      id: z.string().min(1),
      type: z.string(),
      position: positionSchema,
      data: z.looseObject({ agentId: z.string().optional() }),
    })
  ),
  edges: z.array(
    z.looseObject({
      id: z.string().min(1),
      source: z.string(),
      target: z.string(),
    })
  ),
  agents: z.array(
    z.looseObject({
      id: z.string().min(1),
      name: z.string(),
      role: z.string(),
      description: z.string().nullable(),
      provider: z.string(),
      model: z.string(),
      systemPrompt: z.string().nullable(),
      temperature: z.number().int().nullable(),
      maxTokens: z.number().int().nullable(),
      capabilities: z.array(z.unknown()).nullable(),
      topP: z.number().int().nullable(),
      frequencyPenalty: z.number().int().nullable(),
      presencePenalty: z.number().int().nullable(),
      stopSequences: z.array(z.string()).nullable(),
      nodeId: z.string().min(1),
      position: positionSchema,
    })
  ),
});

function validateRestoreSnapshot(data: unknown) {
  const result = restoreSnapshotSchema.safeParse(data);
  if (!result.success) {
    throw new WorkflowRestoreConflictError(
      "Version snapshot is incomplete or invalid; no changes made"
    );
  }
  const snapshot = result.data;
  const nodeIds = new Set(snapshot.nodes.map((node) => node.id));
  const edgeIds = new Set(snapshot.edges.map((edge) => edge.id));
  const agentIds = new Set(snapshot.agents.map((agent) => agent.id));
  const agentByNode = new Map(snapshot.agents.map((agent) => [agent.nodeId, agent]));
  const agentNodes = snapshot.nodes.filter((node) => node.type === "agent");
  if (
    nodeIds.size !== snapshot.nodes.length ||
    edgeIds.size !== snapshot.edges.length ||
    agentIds.size !== snapshot.agents.length ||
    agentByNode.size !== snapshot.agents.length ||
    snapshot.edges.some((edge) => !nodeIds.has(edge.source) || !nodeIds.has(edge.target)) ||
    agentNodes.length !== snapshot.agents.length ||
    agentNodes.some((node) => {
      const agent = agentByNode.get(node.id);
      return !agent || (node.data.agentId !== undefined && node.data.agentId !== agent.id);
    })
  ) {
    throw new WorkflowRestoreConflictError(
      "Version snapshot has inconsistent agent or graph references; no changes made"
    );
  }
  return snapshot;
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
          topP: agent.topP,
          frequencyPenalty: agent.frequencyPenalty,
          presencePenalty: agent.presencePenalty,
          stopSequences: agent.stopSequences,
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
    await db.transaction(async (tx) => {
      // Serialize with createVersion and authorize again while holding the lock.
      const lock = await tx.execute(sql`
        SELECT id FROM workflows WHERE id = ${workflowId} AND user_id = ${userId} FOR UPDATE
      `);
      if (lock.rows.length === 0) throw new WorkflowVersionNotFoundError();

      const version = await tx.query.workflowVersions.findFirst({
        where: and(eq(workflowVersions.id, versionId), eq(workflowVersions.workflowId, workflowId)),
      });
      if (!version || version.workflowId !== workflowId) throw new WorkflowVersionNotFoundError();
      const snapshot = validateRestoreSnapshot(version.data);

      // Lock existing agent identities. Never delete an agent to restore: that
      // cascades historical messages and nulls execution/knowledge references.
      const live = await tx.execute(sql`
        SELECT id FROM agents WHERE workflow_id = ${workflowId} FOR UPDATE
      `);
      const liveIds = new Set(live.rows.map((row) => String(row.id)));
      const snapshotIds = new Set(snapshot.agents.map((agent) => agent.id));
      if ([...liveIds].some((id) => !snapshotIds.has(id))) {
        throw new WorkflowRestoreConflictError(
          "Restore would remove live agents and may destroy their history; no changes made"
        );
      }

      // All authoritative workflow and agent writes, and the restoration record,
      // take place in this transaction. Keep original snapshot data untouched.
      await tx
        .update(workflows)
        .set({
          nodes: snapshot.nodes,
          edges: snapshot.edges,
          name: snapshot.name,
          description: snapshot.description,
          updatedAt: new Date(),
        })
        .where(eq(workflows.id, workflowId));

      for (const agent of snapshot.agents) {
        const {
          id,
          name,
          role,
          description,
          provider,
          model,
          systemPrompt,
          temperature,
          maxTokens,
          capabilities,
          topP,
          frequencyPenalty,
          presencePenalty,
          stopSequences,
          nodeId,
          position,
        } = agent;
        const values = {
          name,
          role,
          description,
          provider,
          model,
          systemPrompt,
          temperature,
          maxTokens,
          capabilities,
          topP,
          frequencyPenalty,
          presencePenalty,
          stopSequences,
          nodeId,
          position,
        };
        if (liveIds.has(id)) {
          const updated = await tx
            .update(agents)
            .set(values)
            .where(and(eq(agents.id, id), eq(agents.workflowId, workflowId)))
            .returning({ id: agents.id });
          if (updated.length !== 1)
            throw new WorkflowRestoreConflictError("Agent changed during restoration");
        } else {
          // Preserve historical identity; never take over an ID from another workflow.
          const inserted = await tx
            .insert(agents)
            .values({ id, workflowId, ...values })
            .onConflictDoNothing({ target: agents.id })
            .returning({ id: agents.id });
          if (inserted.length !== 1)
            throw new WorkflowRestoreConflictError("Historical agent identity is unavailable");
        }
      }

      const [latestVersion] = await tx.query.workflowVersions.findMany({
        where: eq(workflowVersions.workflowId, workflowId),
        orderBy: [desc(workflowVersions.version)],
        limit: 1,
      });
      const [restored] = await tx
        .insert(workflowVersions)
        .values({
          workflowId,
          userId,
          version: (latestVersion?.version ?? version.version) + 1,
          commitMessage: `Restored from version ${version.version}`,
          parentVersionId: latestVersion?.id ?? version.id,
          data: version.data,
        })
        .returning();
      if (!restored) throw new WorkflowRestoreConflictError("Could not record restoration");
    });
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
