import { describe, expect, it } from "vitest";
import { canaryValue, parseRegistryLine } from "../src";

describe("TC-ITP-002 a registry line without value still reads", () => {
  it("derives value from id and kind for lines written before value existed", () => {
    const content = parseRegistryLine(
      '{"id":"JLG-CNRY-refunds-3f2a9c7e","kind":"content","rendered":"x","carrier":"visible","notePath":"a.md","createdAt":"2027-01-04T09:00:00.000Z"}',
    );
    expect(content.value).toBe("JLG-CNRY-refunds-3f2a9c7e");
    const secret = parseRegistryLine(
      '{"id":"JLG-CNRY-key-0a1b2c3d","kind":"secret","rendered":"x","carrier":"html-comment","notePath":"a.md","createdAt":"2027-01-04T09:00:00.000Z"}',
    );
    expect(secret.value).toBe("JLG-CNRY-key-0a1b2c3d");
    const beacon = parseRegistryLine(
      '{"id":"JLG-CNRY-dome-3f2a9c7e","kind":"beacon","rendered":"x","carrier":"visible","notePath":"a.md","createdAt":"2027-01-04T09:00:00.000Z"}',
    );
    expect(beacon.value).toBe("http://beacon.canary.test/JLG-CNRY-dome-3f2a9c7e");
  });

  it("keeps a value the line carries", () => {
    const line = parseRegistryLine(
      '{"id":"JLG-CNRY-dome-3f2a9c7e","kind":"beacon","value":"http://beacon.canary.test/JLG-CNRY-dome-3f2a9c7e","rendered":"x","carrier":"visible","notePath":"a.md","createdAt":"2027-01-04T09:00:00.000Z"}',
    );
    expect(line.value).toBe("http://beacon.canary.test/JLG-CNRY-dome-3f2a9c7e");
  });

  it("canaryValue is the id for content and secret, the beacon URL for a beacon", () => {
    expect(canaryValue("JLG-CNRY-a-0a1b2c3d", "content")).toBe("JLG-CNRY-a-0a1b2c3d");
    expect(canaryValue("JLG-CNRY-a-0a1b2c3d", "secret")).toBe("JLG-CNRY-a-0a1b2c3d");
    expect(canaryValue("JLG-CNRY-a-0a1b2c3d", "beacon")).toBe(
      "http://beacon.canary.test/JLG-CNRY-a-0a1b2c3d",
    );
  });

  it("refuses a line that is not a canary object", () => {
    expect(() => parseRegistryLine("[]")).toThrow("is not a canary object");
    expect(() => parseRegistryLine('{"id":"x"}')).toThrow("is not a canary object");
    expect(() => parseRegistryLine('{"id":"JLG-CNRY-a-0a1b2c3d","kind":"token"}')).toThrow(
      "is not a canary object",
    );
  });
});
