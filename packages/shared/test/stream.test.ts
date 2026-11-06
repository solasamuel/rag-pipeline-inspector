import { describe, expect, it } from "vitest";
import { createSseParser } from "../src";

describe("TC-API-016 SSE parser used by the web client", () => {
  const parse = (...pieces: string[]) => {
    const events: { event: string; data: string }[] = [];
    const parser = createSseParser((e) => events.push(e));
    pieces.forEach((p) => parser.push(p));
    parser.end();
    return events;
  };

  it("parses events split across arbitrary chunk boundaries", () => {
    expect(parse("event: del", 'ta\ndata: {"text":"a"}\n', "\nevent: done\ndata: {}\n\n")).toEqual([
      { event: "delta", data: '{"text":"a"}' },
      { event: "done", data: "{}" },
    ]);
  });

  it("joins multi-line data, ignores comments and accepts CRLF", () => {
    expect(parse(": keep-alive\r\n\r\nevent: x\r\ndata: one\r\ndata: two\r\n\r\n")).toEqual([
      { event: "x", data: "one\ntwo" },
    ]);
  });

  it("defaults the event name to message and flushes a final event without a blank line", () => {
    expect(parse("data: tail")).toEqual([{ event: "message", data: "tail" }]);
  });
});
