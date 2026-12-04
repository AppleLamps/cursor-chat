import { describe, expect, it } from "vitest";
import { sanitizeShellText, takeShellOutput } from "@/lib/shell-output";

describe("shell output", () => {
  it("strips ANSI and control characters", () => {
    expect(sanitizeShellText("ok\u001b[31m!\u0007\n")).toBe("ok!\n");
  });

  it("caps each call and marks the cut", () => {
    const used = new Map<string, number>();
    let last = takeShellOutput(used, "call-1", "x".repeat(2_000));
    expect(last?.truncated).toBe(false);

    for (let index = 0; index < 6; index += 1) {
      const next = takeShellOutput(used, "call-1", "x".repeat(2_000));
      if (next) last = next;
    }

    expect(last?.truncated).toBe(true);
    expect(last?.text.endsWith("… output truncated")).toBe(true);
    expect(takeShellOutput(used, "call-1", "more")).toBeNull();
    expect(takeShellOutput(used, "call-2", "other")?.text).toBe("other");
  });
});