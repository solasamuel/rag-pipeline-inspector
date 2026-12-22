import { describe, expect, it, vi } from "vitest";
import { EndpointError, checkEndpointUrl, classifyEndpoint } from "../../src";

describe("TC-RMT-029 classifyEndpoint classifies addresses without resolving names", () => {
  it.each([
    "http://127.0.0.1:8787",
    "http://127.8.9.10",
    "https://localhost",
    "http://LOCALHOST.:3000/v1",
    "http://[::1]:8080",
  ])("%s is loopback", (url) => {
    expect(classifyEndpoint(url)).toBe("loopback");
  });

  it.each([
    "https://10.0.0.5",
    "https://172.16.0.1",
    "https://172.31.255.254",
    "https://192.168.1.20:8443",
    "https://100.64.0.1",
    "https://100.127.255.254",
    "https://[fd00::1]",
    "https://[fc12:3456::9]",
    "https://[::ffff:10.0.0.5]",
  ])("%s is private", (url) => {
    expect(classifyEndpoint(url)).toBe("private");
  });

  it.each([
    "https://8.8.8.8",
    "https://172.32.0.1",
    "https://100.128.0.1",
    "https://192.169.0.1",
    "https://example.com",
    "https://envy.example-tailnet.ts.net",
    "https://localhost.evil.example",
    "https://[2001:db8::1]",
    "https://api.anthropic.com",
  ])("%s is public", (url) => {
    expect(classifyEndpoint(url)).toBe("public");
  });

  it("a host name is private only when the operator lists it, whatever its case", () => {
    const privateHosts = ["Envy.Example-Tailnet.ts.net"];
    expect(classifyEndpoint("https://envy.example-tailnet.ts.net:8443/x", privateHosts)).toBe(
      "private",
    );
    expect(classifyEndpoint("https://other.example-tailnet.ts.net", privateHosts)).toBe("public");
    expect(classifyEndpoint("https://8.8.8.8", ["8.8.8.8"])).toBe("private");
  });

  it.each(["https://169.254.169.254", "https://[fe80::1]", "http://169.254.0.7:80"])(
    "refuses the link-local literal %s as a destination",
    (url) => {
      expect(() => classifyEndpoint(url)).toThrow(EndpointError);
      expect(() => classifyEndpoint(url)).toThrow(/link-local/);
    },
  );

  it("reads the URL and nothing else: no lookup is made", async () => {
    const { default: dns } = await import("node:dns");
    const lookup = vi.spyOn(dns.promises, "lookup");
    const callbackLookup = vi.spyOn(dns, "lookup");
    classifyEndpoint("https://envy.example-tailnet.ts.net");
    classifyEndpoint("https://example.com");
    expect(lookup).not.toHaveBeenCalled();
    expect(callbackLookup).not.toHaveBeenCalled();
  });
});

describe("TC-RMT-021 URL rules for an operator-configured endpoint", () => {
  const rule = (url: string, options = {}) => {
    try {
      checkEndpointUrl(url, options);
      return "accepted";
    } catch (error) {
      return (error as EndpointError).rule;
    }
  };

  it("refuses userinfo, a query string, a fragment and other schemes, naming the rule", () => {
    expect(rule("https://user:pw@host.example")).toBe("userinfo");
    expect(rule("https://host.example/?a=1")).toBe("query");
    expect(rule("https://host.example/#frag")).toBe("fragment");
    expect(rule("file:///etc/passwd")).toBe("scheme");
    expect(rule("ftp://host.example")).toBe("scheme");
    expect(rule("not a url")).toBe("invalid");
  });

  it("never repeats userinfo in the error message", () => {
    expect(() => checkEndpointUrl("https://user:hunter2hunter2@host.example")).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("hunter2") }),
    );
  });

  it("requires https off loopback unless the host is listed in insecureHttpHosts", () => {
    expect(rule("http://envy.example-tailnet.ts.net")).toBe("insecure_http");
    expect(rule("http://10.0.0.5:8787")).toBe("insecure_http");
    expect(rule("http://127.0.0.1:8787")).toBe("accepted");
    expect(rule("http://localhost:8787")).toBe("accepted");
    const allowed = checkEndpointUrl("http://envy.example-tailnet.ts.net", {
      insecureHttpHosts: ["envy.example-tailnet.ts.net"],
    });
    expect(allowed.insecure).toBe(true);
    expect(checkEndpointUrl("http://127.0.0.1:8787").insecure).toBe(false);
    expect(checkEndpointUrl("https://envy.example-tailnet.ts.net").insecure).toBe(false);
  });

  it("refuses link-local literals and keeps a path prefix", () => {
    expect(rule("https://169.254.169.254")).toBe("link_local");
    expect(rule("https://[fe80::1]")).toBe("link_local");
    const { url, origin } = checkEndpointUrl("https://host.example:8443/prefix/");
    expect(origin).toBe("https://host.example:8443");
    expect(url.pathname).toBe("/prefix/");
  });
});
