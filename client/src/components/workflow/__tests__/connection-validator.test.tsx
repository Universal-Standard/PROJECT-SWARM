import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Node, Edge } from "@xyflow/react";
import { countConnectedComponents, useWorkflowValidation } from "../connection-validator";

const node = (id: string): Node => ({
  id,
  type: "agent",
  position: { x: 0, y: 0 },
  data: { role: "Coder", provider: "openai", model: "gpt-4o" },
});
const edge = (id: string, source: string, target: string): Edge => ({ id, source, target });

describe("workflow graph validation", () => {
  it("marks disconnected valid subgraphs as blocking", () => {
    const nodes = ["a", "b", "c", "d"].map(node);
    const edges = [edge("e1", "a", "b"), edge("e2", "c", "d")];
    expect(countConnectedComponents(nodes, edges)).toBe(2);
    expect(renderHook(() => useWorkflowValidation(nodes, edges)).result.current.hasErrors).toBe(
      true
    );
  });
  it("keeps a single-agent graph valid", () => {
    const nodes = [node("a")];
    expect(countConnectedComponents(nodes, [])).toBe(1);
    expect(renderHook(() => useWorkflowValidation(nodes, [])).result.current.hasErrors).toBe(false);
  });
});
