import { beforeEach, describe, expect, it, vi } from "vitest";
import { Agent, CursorSdkError, FeatureUnavailableError } from "@cursor/sdk";
import { POST } from "@/app/api/chat/steer/route";
import { createAgentSessionToken } from "@/lib/agent-session";

vi.mock("@cursor/sdk", () => ({
  Agent: { getRun: vi.fn() },
  CursorSdkError: class CursorSdkError extends Error {},
  FeatureUnavailableError: class FeatureUnavailableError extends Error {},
  CursorAgentError: class CursorAgentError extends Error {}
}));

const requestBody = {
  apiKey: "key",
  agentId: "agent",
  runId: "run",
  repoUrl: "https://github.com/acme/app",
  branch: "feature/recovery",
  agentMode: "implement" as const,
  modelId: "composer-2.5" as const,
  prompt: "Skip the changelog"
};

function request(body: Record<string, unknown>) {
  return new Request("https://example.test/api/chat/steer", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

describe("chat steer route", () => {
  const steer = vi.fn();

  beforeEach(() => {
    steer.mockReset();
    vi.mocked(Agent.getRun).mockReset().mockResolvedValue({
      agentId: "agent",
      status: "running",
      steer
    } as unknown as Awaited<ReturnType<typeof Agent.getRun>>);
  });

  it("injects text into the running cloud run", async () => {
    steer.mockResolvedValue("complete_delivered");
    const response = await POST(
      request({
        ...requestBody,
        agentSessionToken: createAgentSessionToken(requestBody)
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: "delivered" });
    expect(steer).toHaveBeenCalledWith("Skip the changelog");
  });

  it("returns the follow-up run when Cursor queues the steer", async () => {
    steer.mockResolvedValue({
      outcome: "queued",
      run: { id: "run-next" }
    });
    const response = await POST(
      request({
        ...requestBody,
        agentSessionToken: createAgentSessionToken(requestBody)
      })
    );

    expect(await response.json()).toEqual({ outcome: "queued", runId: "run-next" });
  });

  it("asks the client to send a normal follow-up when the run already ended", async () => {
    vi.mocked(Agent.getRun).mockResolvedValue({
      agentId: "agent",
      status: "finished",
      steer
    } as unknown as Awaited<ReturnType<typeof Agent.getRun>>);
    const response = await POST(
      request({
        ...requestBody,
        agentSessionToken: createAgentSessionToken(requestBody)
      })
    );

    expect(await response.json()).toEqual({ outcome: "followup" });
    expect(steer).not.toHaveBeenCalled();
  });

  it("falls back to a follow-up when steering is not enabled for the account", async () => {
    steer.mockRejectedValue(new FeatureUnavailableError("steering unavailable"));
    const response = await POST(
      request({
        ...requestBody,
        agentSessionToken: createAgentSessionToken(requestBody)
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: "followup" });
  });

  it("rejects a steer whose session does not match the run", async () => {
    const agentSessionToken = createAgentSessionToken({
      ...requestBody,
      branch: "feature/other"
    });
    const response = await POST(request({ ...requestBody, agentSessionToken }));

    expect(response.status).toBe(409);
    expect(Agent.getRun).not.toHaveBeenCalled();
  });

  it("forwards Cursor failures", async () => {
    vi.mocked(Agent.getRun).mockRejectedValue(
      Object.assign(new CursorSdkError("slow down"), {
        status: 429,
        isRetryable: true,
        code: "rate_limited"
      })
    );
    const response = await POST(
      request({
        ...requestBody,
        agentSessionToken: createAgentSessionToken(requestBody)
      })
    );

    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: "rate_limited" });
  });
});