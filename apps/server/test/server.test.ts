import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { checkBindAddress, startServer } from "../src/server";

describe("TC-API-001 server binds to loopback by default", () => {
  it("listens on 127.0.0.1", async () => {
    const { config } = loadConfig({
      argv: ["--port", "0"],
      env: { RPI_TEST_MODE: "1" },
      cwd: process.cwd(),
      readFile: () => undefined,
    });
    const server = await startServer(config);
    try {
      expect((server.address() as AddressInfo).address).toBe("127.0.0.1");
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("refuses a non-loopback host without --allow-remote", () => {
    expect(() => checkBindAddress({ host: "0.0.0.0", allowRemote: false })).toThrow(
      /--allow-remote/,
    );
    expect(checkBindAddress({ host: "0.0.0.0", allowRemote: true })).toMatch(/warning/i);
    expect(checkBindAddress({ host: "127.0.0.1", allowRemote: false })).toBeUndefined();
  });
});
