import { z } from "zod/v4";
import type { Agent, Workflow } from "@shared/schema";
import { ValidationError, WorkflowValidationError } from "@shared/errors";

const nonemptyString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

interface WorkflowNode {
  id: string;
  type: string;
  data: any;
  position: { x: number; y: number };
}

interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
}

// Schema for validating workflow export/import format
const nodeSchema = z.object({
  id: z.string(),
  type: z.string(),
  position: z.object({ x: z.number(), y: z.number() }),
  data: z.record(z.string(), z.any()),
});

const edgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  target: z.string(),
  animated: z.boolean().optional(),
});

export const workflowExportSchema = z.object({
  version: z.string().default("1.0"),
  metadata: z.object({
    name: z.string(),
    description: z.string().optional(),
    category: z.string().optional(),
    author: z.string().optional(),
    createdAt: z.string().optional(),
    updatedAt: z.string().optional(),
    exportedAt: z.string(),
  }),
  workflow: z.object({
    nodes: z.array(nodeSchema),
    edges: z.array(edgeSchema),
  }),
  agents: z
    .array(
      z.object({
        name: z.string(),
        role: z.string(),
        description: z.string().optional(),
        provider: z.string(),
        model: z.string(),
        systemPrompt: z.string().optional().nullable(),
        temperature: z.number().optional(),
        maxTokens: z.number().optional(),
        capabilities: z.array(z.any()).optional(),
        nodeId: z.string(),
        position: z.object({ x: z.number(), y: z.number() }),
      })
    )
    .optional(),
  inputSchema: z.record(z.string(), z.any()).optional(),
  outputSchema: z.record(z.string(), z.any()).optional(),
  includeHistory: z.boolean().optional(),
  includeKnowledge: z.boolean().optional(),
  executionHistory: z.array(z.any()).optional(),
  knowledgeBase: z.array(z.any()).optional(),
});

export type WorkflowExport = z.infer<typeof workflowExportSchema>;

export class WorkflowValidator {
  /**
   * Validate workflow export data
   */
  validateExport(data: unknown): { valid: boolean; errors?: string[]; data?: WorkflowExport } {
    try {
      const validated = workflowExportSchema.parse(data);
      return { valid: true, data: validated };
    } catch (error: unknown) {
      if (error instanceof z.ZodError) {
        const errors = error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
        return { valid: false, errors };
      }
      return {
        valid: false,
        errors: [error instanceof Error ? error.message : "Unknown validation error"],
      };
    }
  }

  /**
   * Check for duplicate node IDs
   */
  checkDuplicateIds(nodes: any[]): string[] {
    const ids = new Set<string>();
    const duplicates: string[] = [];

    for (const node of nodes) {
      if (ids.has(node.id)) {
        duplicates.push(node.id);
      }
      ids.add(node.id);
    }

    return duplicates;
  }

  /**
   * Validate workflow structure
   */
  validateWorkflowStructure(nodes: any[], edges: any[]): { valid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Check for orphaned nodes (nodes with no connections)
    const connectedNodes = new Set<string>();
    edges.forEach((edge) => {
      connectedNodes.add(edge.source);
      connectedNodes.add(edge.target);
    });

    const orphanedNodes = nodes.filter(
      (node) => node.type === "agent" && !connectedNodes.has(node.id)
    );

    if (orphanedNodes.length > 0) {
      errors.push(
        `Found ${orphanedNodes.length} orphaned node(s): ${orphanedNodes.map((n) => n.id).join(", ")}`
      );
    }

    // Check for invalid edge references
    const nodeIds = new Set(nodes.map((n) => n.id));
    edges.forEach((edge) => {
      if (!nodeIds.has(edge.source)) {
        errors.push(`Edge ${edge.id} references non-existent source node: ${edge.source}`);
      }
      if (!nodeIds.has(edge.target)) {
        errors.push(`Edge ${edge.id} references non-existent target node: ${edge.target}`);
      }
    });

    // Check for cycles (simple detection)
    const hasCycle = this.detectCycle(nodes, edges);
    if (hasCycle) {
      errors.push("Workflow contains a cycle - this may cause infinite loops");
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Simple cycle detection using DFS
   */
  private detectCycle(nodes: any[], edges: any[]): boolean {
    const graph = new Map<string, string[]>();

    // Build adjacency list
    nodes.forEach((node) => graph.set(node.id, []));
    edges.forEach((edge) => {
      const neighbors = graph.get(edge.source) || [];
      neighbors.push(edge.target);
      graph.set(edge.source, neighbors);
    });

    const visited = new Set<string>();
    const recursionStack = new Set<string>();

    const dfs = (nodeId: string): boolean => {
      visited.add(nodeId);
      recursionStack.add(nodeId);

      const neighbors = graph.get(nodeId) || [];
      for (const neighbor of neighbors) {
        if (!visited.has(neighbor)) {
          if (dfs(neighbor)) return true;
        } else if (recursionStack.has(neighbor)) {
          return true; // Cycle detected
        }
      }

      recursionStack.delete(nodeId);
      return false;
    };

    for (const node of nodes) {
      if (!visited.has(node.id)) {
        if (dfs(node.id)) return true;
      }
    }

    return false;
  }

  /**
   * Generate unique IDs for imported workflow to avoid conflicts
   */
  generateUniqueIds(nodes: any[], edges: any[]): { nodes: any[]; edges: any[] } {
    const idMap = new Map<string, string>();

    // Generate new IDs for all nodes
    const newNodes = nodes.map((node) => {
      const newId = `${node.id}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      idMap.set(node.id, newId);
      return { ...node, id: newId };
    });

    // Update edge references
    const newEdges = edges.map((edge) => ({
      ...edge,
      id: `${edge.id}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      source: idMap.get(edge.source) || edge.source,
      target: idMap.get(edge.target) || edge.target,
    }));

    return { nodes: newNodes, edges: newEdges };
  }

  /**
   * Validates a workflow for common issues
   */
  validate(workflow: Workflow, agents?: Agent[]): { valid: boolean; errors: ValidationError[] } {
    const errors: ValidationError[] = [];
    // Workflow nodes and edges are JSONB values, so static casts alone are insufficient.
    if (!Array.isArray(workflow.nodes) || !Array.isArray(workflow.edges)) {
      errors.push({
        field: "workflow",
        message: "Nodes and edges must be arrays",
        code: "INVALID_GRAPH_FORMAT",
      });
      return { valid: false, errors };
    }
    const nodes = workflow.nodes as WorkflowNode[];
    const edges = workflow.edges as WorkflowEdge[];

    if (nodes.some((node) => !isRecord(node)) || edges.some((edge) => !isRecord(edge))) {
      errors.push({
        field: "workflow",
        message: "Each node and edge must be an object",
        code: "INVALID_GRAPH_ELEMENT",
      });
      return { valid: false, errors };
    }

    // Check if workflow has nodes
    if (nodes.length === 0) {
      errors.push({
        field: "nodes",
        message: "Workflow must have at least one node",
        code: "EMPTY_WORKFLOW",
      });
      return { valid: false, errors };
    }

    // Validate nodes have required fields
    const nodeFieldErrors = this.validateNodeFields(nodes);
    errors.push(...nodeFieldErrors);
    const edgeErrors = this.validateEdges(nodes, edges);
    errors.push(...edgeErrors);
    // Never traverse malformed or ambiguous identifiers.
    if (errors.length > 0) return { valid: false, errors };

    // Detect cycles in the workflow
    const cycleErrors = this.detectCycles(nodes, edges);
    errors.push(...cycleErrors);

    // Detect orphan nodes (nodes with no connections)
    const orphanErrors = this.detectOrphanNodes(nodes, edges);
    errors.push(...orphanErrors);

    // Detect disconnected workflow segments
    const disconnectedErrors = this.detectDisconnectedSegments(nodes, edges);
    errors.push(...disconnectedErrors);

    // Omitted agents means graph-only validation; an explicit empty array means no configurations.
    if (agents !== undefined) {
      errors.push(...this.validateAgentConfigurations(workflow.id, nodes, agents));
    }

    return {
      valid: errors.length === 0,
      errors,
    };
  }

  /**
   * Validates that nodes have all required fields
   */
  private validateNodeFields(nodes: WorkflowNode[]): ValidationError[] {
    const errors: ValidationError[] = [];

    const ids = new Set<string>();
    for (const node of nodes) {
      if (!nonemptyString(node.id)) {
        errors.push({
          field: `nodes`,
          message: "Node is missing required field: id",
          code: "MISSING_NODE_ID",
        });
      }

      if (nonemptyString(node.id)) {
        if (ids.has(node.id)) {
          errors.push({
            field: "nodes",
            message: `Duplicate node ID "${node.id}"`,
            code: "DUPLICATE_NODE_ID",
          });
        }
        ids.add(node.id);
      }

      if (!nonemptyString(node.type)) {
        errors.push({
          field: `nodes[${node.id}].type`,
          message: `Node "${node.id}" is missing required field: type`,
          code: "MISSING_NODE_TYPE",
        });
      }

      // The current execution engine only supports agent nodes; other types would be skipped.
      if (nonemptyString(node.type) && node.type !== "agent") {
        errors.push({
          field: `nodes[${node.id}].type`,
          message: `Unsupported node type "${node.type}"`,
          code: "UNSUPPORTED_NODE_TYPE",
        });
      }
      if (node.type === "agent") {
        if (!isRecord(node.data)) {
          errors.push({
            field: `nodes[${node.id}].data`,
            message: `Agent node "${node.id}" is missing data`,
            code: "MISSING_NODE_DATA",
          });
        } else {
          if (!nonemptyString(node.data.role)) {
            errors.push({
              field: `nodes[${node.id}].data.role`,
              message: `Agent node "${node.id}" is missing role`,
              code: "MISSING_AGENT_ROLE",
            });
          }

          if (!nonemptyString(node.data.provider)) {
            errors.push({
              field: `nodes[${node.id}].data.provider`,
              message: `Agent node "${node.id}" is missing provider`,
              code: "MISSING_AGENT_PROVIDER",
            });
          }

          if (!nonemptyString(node.data.model)) {
            errors.push({
              field: `nodes[${node.id}].data.model`,
              message: `Agent node "${node.id}" is missing model`,
              code: "MISSING_AGENT_MODEL",
            });
          }
        }
      }

      if (
        !node.position ||
        !Number.isFinite(node.position.x) ||
        !Number.isFinite(node.position.y)
      ) {
        errors.push({
          field: `nodes[${node.id}].position`,
          message: `Node "${node.id}" has invalid position`,
          code: "INVALID_NODE_POSITION",
        });
      }
    }

    return errors;
  }

  /**
   * Detects cycles in the workflow graph using DFS
   */
  private detectCycles(nodes: WorkflowNode[], edges: WorkflowEdge[]): ValidationError[] {
    const adjacency = new Map(nodes.map((node) => [node.id, [] as string[]]));
    const indegree = new Map(nodes.map((node) => [node.id, 0]));
    for (const edge of edges) {
      adjacency.get(edge.source)!.push(edge.target);
      indegree.set(edge.target, indegree.get(edge.target)! + 1);
    }
    // Kahn's algorithm avoids recursion/stack exhaustion on long valid DAGs.
    const queue = nodes.filter((node) => indegree.get(node.id) === 0).map((node) => node.id);
    for (let index = 0; index < queue.length; index++) {
      for (const next of adjacency.get(queue[index])!) {
        const remaining = indegree.get(next)! - 1;
        indegree.set(next, remaining);
        if (remaining === 0) queue.push(next);
      }
    }
    return queue.length === nodes.length
      ? []
      : [
          {
            field: "edges",
            message: "Circular dependency detected in workflow",
            code: "CIRCULAR_DEPENDENCY",
          },
        ];
  }

  /**
   * Detects orphan nodes (nodes with no incoming or outgoing connections)
   */
  private detectOrphanNodes(nodes: WorkflowNode[], edges: WorkflowEdge[]): ValidationError[] {
    const errors: ValidationError[] = [];

    // Skip orphan detection if there's only one node (it's the entire workflow)
    if (nodes.length <= 1) {
      return errors;
    }

    const connectedNodes = new Set<string>();
    edges.forEach((edge) => {
      connectedNodes.add(edge.source);
      connectedNodes.add(edge.target);
    });

    for (const node of nodes) {
      if (!connectedNodes.has(node.id)) {
        errors.push({
          field: `nodes[${node.id}]`,
          message: `Node "${node.id}" (${node.data?.label || node.type}) has no connections`,
          code: "ORPHAN_NODE",
        });
      }
    }

    return errors;
  }

  /**
   * Detects disconnected segments in the workflow
   */
  private detectDisconnectedSegments(
    nodes: WorkflowNode[],
    edges: WorkflowEdge[]
  ): ValidationError[] {
    const errors: ValidationError[] = [];

    // Skip if only one node or no nodes
    if (nodes.length <= 1) {
      return errors;
    }

    // Build adjacency list (undirected for connectivity check)
    const adjList = new Map<string, Set<string>>();
    nodes.forEach((node) => adjList.set(node.id, new Set()));
    edges.forEach((edge) => {
      adjList.get(edge.source)?.add(edge.target);
      adjList.get(edge.target)?.add(edge.source);
    });

    // BFS to find connected components
    const visited = new Set<string>();
    const components: string[][] = [];

    const bfs = (startNode: string): string[] => {
      const queue = [startNode];
      const component: string[] = [];
      visited.add(startNode);

      for (let index = 0; index < queue.length; index++) {
        const current = queue[index];
        component.push(current);

        const neighbors = adjList.get(current) || new Set();
        for (const neighbor of neighbors) {
          if (!visited.has(neighbor)) {
            visited.add(neighbor);
            queue.push(neighbor);
          }
        }
      }

      return component;
    };

    // Find all connected components
    for (const node of nodes) {
      if (!visited.has(node.id)) {
        const component = bfs(node.id);
        components.push(component);
      }
    }

    // If there's more than one component, workflow is disconnected
    if (components.length > 1) {
      errors.push({
        field: "workflow",
        message: `Workflow has ${components.length} disconnected segments. All nodes must be connected.`,
        code: "DISCONNECTED_WORKFLOW",
      });
    }

    return errors;
  }

  /**
   * Validates that edges reference existing nodes
   */
  private validateEdges(nodes: WorkflowNode[], edges: WorkflowEdge[]): ValidationError[] {
    const errors: ValidationError[] = [];
    const nodeIds = new Set(nodes.map((n) => n.id));

    const ids = new Set<string>();
    for (const edge of edges) {
      if (!nonemptyString(edge.id)) {
        errors.push({
          field: "edges",
          message: "Edge is missing required field: id",
          code: "MISSING_EDGE_ID",
        });
      }

      if (nonemptyString(edge.id)) {
        if (ids.has(edge.id)) {
          errors.push({
            field: "edges",
            message: `Duplicate edge ID "${edge.id}"`,
            code: "DUPLICATE_EDGE_ID",
          });
        }
        ids.add(edge.id);
      }

      if (!nonemptyString(edge.source)) {
        errors.push({
          field: `edges[${edge.id}].source`,
          message: `Edge "${edge.id}" is missing source`,
          code: "MISSING_EDGE_SOURCE",
        });
      } else if (!nodeIds.has(edge.source)) {
        errors.push({
          field: `edges[${edge.id}].source`,
          message: `Edge "${edge.id}" references non-existent source node "${edge.source}"`,
          code: "INVALID_EDGE_SOURCE",
        });
      }

      if (!nonemptyString(edge.target)) {
        errors.push({
          field: `edges[${edge.id}].target`,
          message: `Edge "${edge.id}" is missing target`,
          code: "MISSING_EDGE_TARGET",
        });
      } else if (!nodeIds.has(edge.target)) {
        errors.push({
          field: `edges[${edge.id}].target`,
          message: `Edge "${edge.id}" references non-existent target node "${edge.target}"`,
          code: "INVALID_EDGE_TARGET",
        });
      }
    }

    return errors;
  }

  /**
   * Validates that agent nodes are backed by valid agent configurations
   */
  private validateAgentConfigurations(
    workflowId: string,
    nodes: WorkflowNode[],
    agents: Agent[]
  ): ValidationError[] {
    const errors: ValidationError[] = [];
    const agentNodes = nodes.filter((node) => node.type === "agent");

    const agentByNodeId = new Map<string, Agent>();
    for (const agent of agents) {
      if (agent.workflowId !== workflowId) {
        errors.push({
          field: "agents",
          message: "Agent configuration belongs to another workflow",
          code: "AGENT_WORKFLOW_MISMATCH",
        });
        continue;
      }
      if (agentByNodeId.has(agent.nodeId)) {
        errors.push({
          field: `agents[${agent.nodeId}]`,
          message: "Multiple agent configurations for the same node",
          code: "DUPLICATE_AGENT_CONFIGURATION",
        });
      }
      agentByNodeId.set(agent.nodeId, agent);
    }

    for (const node of agentNodes) {
      const agent = agentByNodeId.get(node.id);
      if (!agent) {
        errors.push({
          field: `agents[${node.id}]`,
          message: `Agent node "${node.id}" is missing an agent configuration`,
          code: "MISSING_AGENT_CONFIGURATION",
        });
        continue;
      }

      if (!nonemptyString(agent.name)) {
        errors.push({
          field: `agents[${agent.id}].name`,
          message: `Agent configuration for node "${node.id}" is missing a name`,
          code: "MISSING_AGENT_NAME",
        });
      }

      if (!nonemptyString(agent.role)) {
        errors.push({
          field: `agents[${agent.id}].role`,
          message: `Agent configuration for node "${node.id}" is missing a role`,
          code: "MISSING_AGENT_ROLE",
        });
      }

      if (!nonemptyString(agent.provider)) {
        errors.push({
          field: `agents[${agent.id}].provider`,
          message: `Agent configuration for node "${node.id}" is missing a provider`,
          code: "MISSING_AGENT_PROVIDER",
        });
      }

      if (!nonemptyString(agent.model)) {
        errors.push({
          field: `agents[${agent.id}].model`,
          message: `Agent configuration for node "${node.id}" is missing a model`,
          code: "MISSING_AGENT_MODEL",
        });
      }
    }

    return errors;
  }

  /**
   * Throws a WorkflowValidationError if validation fails
   */
  validateOrThrow(workflow: Workflow, agents?: Agent[]): void {
    const result = this.validate(workflow, agents);
    if (!result.valid) {
      throw new WorkflowValidationError(result.errors);
    }
  }
}

export const workflowValidator = new WorkflowValidator();
