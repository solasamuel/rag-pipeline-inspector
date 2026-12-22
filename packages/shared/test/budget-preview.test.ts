import { describe, expect, it } from "vitest";
import flats from "../../../fixtures/payloads/remote-flats-600.json" with { type: "json" };
import publicNights from "../../../fixtures/payloads/remote-public-600.json" with { type: "json" };
import release010 from "../../../fixtures/payloads/release-0.1.0-sample.json" with { type: "json" };
import { detectDrift } from "../src/drift";
import { packToBudget } from "../src/pack";
import { buildPreview, selectByBudget } from "../src/preview";
import type { ClientSettings } from "../src/drift";
import type { InspectionPayload } from "../src/types";

const payload = flats as unknown as InspectionPayload;
const executedSettings = (p: InspectionPayload): ClientSettings => ({
  threshold: p.request.threshold,
  systemPromptTemplate: p.request.systemPromptTemplate,
  chunkOrdering: p.request.chunkOrdering,
  ...(p.request.budgetTokens !== undefined ? { budgetTokens: p.request.budgetTokens } : {}),
});
const ids = (chunks: readonly { id: string }[]) => chunks.map((c) => c.id);

describe("TC-HYB-001 budget preview: executed prompt at the executed budget, rebuilt prompt otherwise", () => {
  it("returns the payload's own prompt and the remote partition at the executed budget", () => {
    const preview = buildPreview(payload, executedSettings(payload));
    expect(preview.prompt).toBe(payload.prompt);
    expect(ids(preview.accepted)).toEqual(payload.prompt.includedChunkIds);
    expect(ids(preview.rejected)).toEqual(ids(payload.retrievedChunks.filter((c) => c.rejected)));
    expect(preview.budget).toMatchObject({
      budgetTokens: 600,
      tokensUsed: 590,
      executed: true,
      nextInLine: { shortfall: 173 },
    });
    expect(preview.budget!.nextInLine!.chunk.id).toBe("c-calib-flats-exposure");
  });

  it("re-packs with the shared packer at another budget and rebuilds the prompt in pack order", () => {
    const preview = buildPreview(payload, { ...executedSettings(payload), budgetTokens: 900 });
    const rule = payload.metadata.pipeline!.pack;
    const expected = packToBudget(payload.retrievedChunks, 900, rule)
      .filter((c) => !c.rejected)
      .sort((a, b) => a.provenance!.pack.order! - b.provenance!.pack.order!);
    expect(ids(preview.accepted)).toEqual(ids(expected));
    expect(preview.prompt).not.toBe(payload.prompt);
    expect(preview.prompt.includedChunkIds).toEqual(ids(expected));
    expect(preview.budget).toMatchObject({
      budgetTokens: 900,
      tokensUsed: expected.at(-1)!.provenance!.pack.runningTotal,
      executed: false,
    });
    for (const chunk of preview.rejected)
      expect(preview.prompt.userMessage).not.toContain(chunk.text);
  });

  it("names the next chunk in line and its shortfall, or none when everything fits", () => {
    const at900 = selectByBudget(payload.retrievedChunks, 900, payload.metadata.pipeline!.pack);
    expect(at900.nextInLine).toEqual({
      chunk: expect.objectContaining({ id: "c-calib-flats-twilight" }),
      shortfall: 13,
    });
    const everything = publicNights as unknown as InspectionPayload;
    const preview = buildPreview(everything, executedSettings(everything));
    expect(preview.budget!.nextInLine).toBeUndefined();
    expect(preview.budget!.everyCandidatePacked).toBe(true);
    expect(preview.budget!.repackableTokens).toBe(310);
  });

  it("counts only re-packable candidates toward the slider range", () => {
    const selection = selectByBudget(payload.retrievedChunks, 600, payload.metadata.pipeline!.pack);
    expect(selection.repackableTokens).toBe(
      payload.retrievedChunks.reduce((sum, c) => sum + c.provenance!.pack.tokens, 0),
    );
  });

  it("detectDrift reports budget at 900, nothing at the executed budget, and threshold drift still works for v1", () => {
    expect(
      detectDrift(payload.request, { ...executedSettings(payload), budgetTokens: 900 }),
    ).toEqual({
      drifted: true,
      reasons: ["budget"],
    });
    expect(detectDrift(payload.request, executedSettings(payload))).toEqual({
      drifted: false,
      reasons: [],
    });
    // A budget run does not use the threshold, so a different one is not drift.
    expect(
      detectDrift(payload.request, { ...executedSettings(payload), threshold: 0.1 }).drifted,
    ).toBe(false);

    const v1 = release010 as unknown as InspectionPayload;
    expect(detectDrift(v1.request, executedSettings(v1))).toEqual({ drifted: false, reasons: [] });
    expect(detectDrift(v1.request, { ...executedSettings(v1), threshold: 0.2 }).reasons).toEqual([
      "threshold",
    ]);
  });
});
