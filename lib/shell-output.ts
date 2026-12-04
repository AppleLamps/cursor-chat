const MAX_SHELL_CHARS_PER_CALL = 12_000;
const MAX_SHELL_CHARS_PER_EVENT = 2_000;

/** Drop ANSI and other control characters while keeping newlines and tabs. */
export function sanitizeShellText(value: string) {
  return value
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/**
 * Keep a bounded slice of one shell stream chunk. `usedByCall` is the number
 * of characters already forwarded for that tool call.
 */
export function takeShellOutput(
  usedByCall: Map<string, number>,
  callId: string,
  content: string
): { text: string; truncated: boolean } | null {
  const id = callId.trim();
  const clean = sanitizeShellText(content);
  if (!id || !clean) return null;

  const used = usedByCall.get(id) ?? 0;
  if (used >= MAX_SHELL_CHARS_PER_CALL) return null;

  const room = MAX_SHELL_CHARS_PER_CALL - used;
  const sliced = clean.slice(0, Math.min(MAX_SHELL_CHARS_PER_EVENT, room));
  if (!sliced) return null;

  const truncated = sliced.length < clean.length || used + sliced.length >= MAX_SHELL_CHARS_PER_CALL;
  usedByCall.set(id, truncated ? MAX_SHELL_CHARS_PER_CALL : used + sliced.length);
  return {
    text: truncated ? `${sliced}\n… output truncated` : sliced,
    truncated
  };
}
