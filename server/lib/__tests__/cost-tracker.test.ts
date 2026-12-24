import { describe, it, expect, beforeEach, vi } from "vitest";
import { CostTracker } from "../cost-tracker";

// Mock database returning the same canonical columns that Drizzle inserts.
vi.mock("../../db", () => ({
  db: {
    insert: vi.fn().mockImplementation(() => ({
      values: vi.fn().mockImplementation((data: Record<string, unknown>) => ({
        returning: vi.fn().mockResolvedValue([
          {
            id: "cost_1",
            executionId: data.executionId,
            agentId: data.agentId,
            provider: data.provider,
            model: data.model,
            promptTokens: data.promptTokens,
            completionTokens: data.completionTokens,
            totalTokens: data.totalTokens,
            costUsd: data.costUsd,
            timestamp: new Date(),
          },
        ]),
      })),
    })),
    select: vi.fn(),
    query: {
      providerPricing: {
        findFirst: vi.fn().mockResolvedValue({
          id: 1,
          provider: "openai",
          model: "gpt-4",
          inputTokenPrice: 3000, // Per 1M tokens in cents
          outputTokenPrice: 6000,
          currency: "USD",
        }),
      },
    },
  },
}));

describe("CostTracker", () => {
  let costTracker: CostTracker;

  beforeEach(() => {
    costTracker = new CostTracker();
    vi.clearAllMocks();
  });

  describe("trackExecutionCost", () => {
    it("should calculate cost correctly for OpenAI GPT-4", async () => {
      const result = await costTracker.trackExecutionCost(
        "exec_123",
        "agent_1",
        "openai",
        "gpt-4",
        {
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
        }
      );

      expect(result).toBeDefined();
      // (1000/1M * 3000) + (500/1M * 6000) = 3 + 3 = 6 cents
      expect(result.costUsd).toBe(6);
      expect(result.provider).toBe("openai");
      expect(result.model).toBe("gpt-4");
    });

    it("should store token usage", async () => {
      const result = await costTracker.trackExecutionCost(
        "exec_123",
        "agent_1",
        "openai",
        "gpt-4",
        {
          inputTokens: 2000,
          outputTokens: 1000,
          totalTokens: 3000,
        }
      );

      expect(result.promptTokens).toBe(2000);
      expect(result.completionTokens).toBe(1000);
      expect(result.totalTokens).toBe(3000);
    });

    it("should handle unknown provider gracefully", async () => {
      const { db } = await import("../../db");
      vi.mocked(db.query.providerPricing.findFirst).mockResolvedValueOnce(undefined);

      const result = await costTracker.trackExecutionCost(
        "exec_123",
        "agent_1",
        "unknown",
        "unknown-model",
        {
          inputTokens: 1000,
          outputTokens: 500,
          totalTokens: 1500,
        }
      );

      expect(result.costUsd).toBe(0); // No pricing = $0 estimate
    });
  });

  describe("initializePricing", () => {
    it("should initialize default pricing for all providers", async () => {
      await costTracker.initializePricing();

      // Should have called findFirst for each default pricing entry
      const { db } = await import("../../db");
      expect(db.query.providerPricing.findFirst).toHaveBeenCalled();
    });
  });

  describe("cost calculations", () => {
    it("should calculate Anthropic Claude Opus costs correctly", async () => {
      const { db } = await import("../../db");
      vi.mocked(db.query.providerPricing.findFirst).mockResolvedValueOnce({
        id: 2,
        provider: "anthropic",
        model: "claude-3-opus-20240229",
        inputTokenPrice: 1500,
        outputTokenPrice: 7500,
        currency: "USD",
      });

      const result = await costTracker.trackExecutionCost(
        "exec_456",
        "agent_2",
        "anthropic",
        "claude-3-opus-20240229",
        {
          inputTokens: 2000,
          outputTokens: 1000,
          totalTokens: 3000,
        }
      );

      // (2000/1M * 1500) + (1000/1M * 7500) = 3 + 7.5 = 10.5 cents, rounded to 11
      expect(result.costUsd).toBe(11);
    });

    it("should calculate Gemini costs correctly", async () => {
      const { db } = await import("../../db");
      vi.mocked(db.query.providerPricing.findFirst).mockResolvedValueOnce({
        id: 3,
        provider: "gemini",
        model: "gemini-1.5-pro",
        inputTokenPrice: 125,
        outputTokenPrice: 500,
        currency: "USD",
      });

      const result = await costTracker.trackExecutionCost(
        "exec_789",
        "agent_3",
        "gemini",
        "gemini-1.5-pro",
        {
          inputTokens: 10000,
          outputTokens: 5000,
          totalTokens: 15000,
        }
      );

      // (10000/1M * 125) + (5000/1M * 500) = 1.25 + 2.5 = 3.75 cents, rounded to 4
      expect(result.costUsd).toBe(4);
    });
  });

  describe("edge cases", () => {
    it("rejects invalid token counts before database writes", async () => {
      const { db } = await import("../../db");
      for (const invalid of [-1, 1.5, Infinity, 2147483648]) {
        await expect(
          costTracker.trackExecutionCost("e", "a", "openai", "gpt-4", {
            inputTokens: invalid,
            outputTokens: 0,
            totalTokens: 0,
          })
        ).rejects.toThrow(RangeError);
      }
      expect(db.insert).not.toHaveBeenCalled();
    });

    it("should handle zero tokens", async () => {
      const result = await costTracker.trackExecutionCost(
        "exec_zero",
        "agent_zero",
        "openai",
        "gpt-4",
        {
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
        }
      );

      expect(result.costUsd).toBe(0);
    });

    it("should round costs to nearest cent", async () => {
      const { db } = await import("../../db");
      vi.mocked(db.query.providerPricing.findFirst).mockResolvedValueOnce({
        id: 1,
        provider: "openai",
        model: "gpt-3.5-turbo",
        inputTokenPrice: 50,
        outputTokenPrice: 150,
        currency: "USD",
      });

      const result = await costTracker.trackExecutionCost(
        "exec_round",
        "agent_round",
        "openai",
        "gpt-3.5-turbo",
        {
          inputTokens: 333,
          outputTokens: 333,
          totalTokens: 666,
        }
      );

      // Cost should be rounded integer
      expect(result.costUsd).toBe(0);
    });
  });

  describe("historical analytics and CSV export", () => {
    const rows = [
      {
        cost: {
          costUsd: 6,
          agentId: null,
          provider: "openai",
          model: "gpt-4",
          promptTokens: 1,
          completionTokens: 2,
          totalTokens: 3,
          timestamp: new Date("2026-01-01"),
        },
        execution: { id: "e1", workflowId: "w1" },
        agent: null,
        workflowName: "Workflow",
      },
      {
        cost: {
          costUsd: 4,
          agentId: "a",
          provider: "openai",
          model: "gpt-4",
          promptTokens: 1,
          completionTokens: 2,
          totalTokens: 3,
          timestamp: new Date("2026-01-01"),
        },
        execution: { id: "e1", workflowId: "w1" },
        agent: { id: "a", name: '=HYPERLINK("https://example.invalid")' },
        workflowName: "Workflow",
      },
    ];
    async function mockRead() {
      const { db } = await import("../../db");
      const where = vi.fn().mockResolvedValue(rows);
      const chain = { from: vi.fn(), innerJoin: vi.fn(), leftJoin: vi.fn(), where };
      chain.from.mockReturnValue(chain);
      chain.innerJoin.mockReturnValue(chain);
      chain.leftJoin.mockReturnValue(chain);
      vi.mocked(db.select).mockReturnValue(chain as never);
      return { where, chain };
    }
    it("counts distinct executions rather than per-agent cost records", async () => {
      await mockRead();
      const result = await costTracker.getMostExpensiveWorkflows("user");
      expect(result).toEqual([
        { workflowId: "w1", workflowName: "Workflow", totalCost: 10, executionCount: 1 },
      ]);
    });
    it("retains historical cost when the agent was deleted", async () => {
      const { chain } = await mockRead();
      const result = await costTracker.getCostAnalytics(
        "user",
        new Date("2026-01-01"),
        new Date("2026-01-02")
      );
      expect(chain.leftJoin).toHaveBeenCalled();
      expect(result.totalCost).toBe(10);
      expect(result.breakdown.byAgent).toContainEqual({
        agentId: "deleted",
        agentName: "Deleted agent",
        cost: 6,
      });
    });
    it("exports the correct unit, escapes quotes and neutralizes formula injection", async () => {
      await mockRead();
      const result = await costTracker.exportCostReport(
        "user",
        new Date("2026-01-01"),
        new Date("2026-01-02")
      );
      expect(result).toContain("Estimated cost (USD cents)");
      expect(result).toContain("Deleted agent");
      expect(result).toContain(`"'=HYPERLINK(""https://example.invalid"")"`);
    });
  });
});
