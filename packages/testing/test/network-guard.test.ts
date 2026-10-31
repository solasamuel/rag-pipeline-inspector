import { describe, expect, it } from "vitest";

describe("TC-FND-006 tests cannot make outbound network calls", () => {
  it("rejects fetch to an external host with a descriptive error", async () => {
    await expect(fetch("https://api.anthropic.com/v1/messages")).rejects.toThrow(
      /network access is blocked in tests.*api\.anthropic\.com/i,
    );
  });

  it("allows loopback addresses (for local service containers)", async () => {
    // Connection refused is fine: what matters is that the guard did not block it.
    const error = await fetch("http://127.0.0.1:1/").catch((e: unknown) => e);
    expect(String(error)).not.toMatch(/network access is blocked/i);
  });
});
