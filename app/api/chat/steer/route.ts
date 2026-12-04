import {
  Agent,
  CursorSdkError,
  FeatureUnavailableError,
  type ModelSelection,
  type SteerAckOutcome
} from "@cursor/sdk";
import { NextResponse } from "next/server";
import { parseAgentMode } from "@/lib/agent-mode";
import { verifyAgentSessionToken } from "@/lib/agent-session";
import { DEFAULT_BRANCH } from "@/lib/defaults";
import { normalizeModelSelection } from "@/lib/model-catalog";
import { readControlBody } from "@/lib/rate-limit";
import { trimmedString, validateBranch, validateRepoUrl } from "@/lib/validate";

type SteerRequest = {
  apiKey?: string;
  agentId?: string;
  agentSessionToken?: string;
  runId?: string;
  repoUrl?: string;
  branch?: string;
  agentMode?: string;
  modelId?: string;
  model?: ModelSelection;
  prompt?: string;
};

const MAX_STEER_CHARS = 4_000;
const PRIVATE_HEADERS = { "Cache-Control": "private, no-store" };

function steerResult(outcome: "delivered" | "followup" | "queued", runId?: string) {
  return NextResponse.json(
    { outcome, ...(runId ? { runId } : {}) },
    { headers: PRIVATE_HEADERS }
  );
}

function outcomeFromAck(ack: SteerAckOutcome) {
  if (ack === "complete_delivered") return steerResult("delivered");
  if (ack === "revert_to_followup") return steerResult("followup");
  return steerResult("queued", ack.run?.id);
}

export async function POST(request: Request) {
  const parsedBody = await readControlBody<SteerRequest>(request);
  if (!parsedBody.ok) return parsedBody.response;

  const body = parsedBody.body;
  const apiKey = trimmedString(body.apiKey);
  const agentId = trimmedString(body.agentId);
  const agentSessionToken = trimmedString(body.agentSessionToken);
  const runId = trimmedString(body.runId);
  const prompt = trimmedString(body.prompt);
  const agentMode = parseAgentMode(body.agentMode);
  const repoValidation = validateRepoUrl(body.repoUrl);
  const branchValidation = validateBranch(trimmedString(body.branch) || DEFAULT_BRANCH);
  const model = normalizeModelSelection(body.model, body.modelId);

  if (!apiKey || !agentId || !runId || !prompt) {
    return NextResponse.json(
      { error: "API key, agent ID, run ID, and a steer message are required." },
      { status: 400 }
    );
  }
  if (prompt.length > MAX_STEER_CHARS) {
    return NextResponse.json(
      { error: `Keep a steer under ${MAX_STEER_CHARS.toLocaleString()} characters.` },
      { status: 413 }
    );
  }
  if (!repoValidation.ok) {
    return NextResponse.json({ error: repoValidation.error }, { status: 400 });
  }
  if (!branchValidation.ok) {
    return NextResponse.json({ error: branchValidation.error }, { status: 400 });
  }
  if (!model) {
    return NextResponse.json({ error: "A valid model is required." }, { status: 400 });
  }

  const session = verifyAgentSessionToken(
    agentSessionToken,
    {
      agentId,
      apiKey,
      repoUrl: repoValidation.value.url,
      branch: branchValidation.value,
      agentMode,
      modelId: model.id,
      modelParams: model.params
    },
    { observationOnly: true }
  );
  if (!session.valid) {
    return NextResponse.json(
      { error: "This agent session is not authorized to steer the run." },
      { status: 409 }
    );
  }

  try {
    const run = await Agent.getRun(runId, { runtime: "cloud", agentId, apiKey });
    if (run.agentId !== agentId) {
      return NextResponse.json(
        { error: "Run does not belong to this agent." },
        { status: 409 }
      );
    }
    // A finished run, or an account that cannot steer, still needs the text
    // delivered. The caller sends it as the next message instead.
    if (run.status !== "running" || typeof run.steer !== "function") {
      return steerResult("followup");
    }
    return outcomeFromAck(await run.steer(prompt));
  } catch (error) {
    if (error instanceof FeatureUnavailableError) return steerResult("followup");
    if (error instanceof CursorSdkError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          retryable: error.isRetryable,
          requestId: error.requestId
        },
        { status: error.status && error.status >= 400 ? error.status : 502 }
      );
    }
    throw error;
  }
}
