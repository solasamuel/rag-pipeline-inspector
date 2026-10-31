import { describe, expect, it } from "vitest";
import { initialState, inspectionReducer } from "../src/state/inspection";
import { makePayload } from "./fixtures";

describe("TC-UI-003 inspection reducer transitions", () => {
  const payload = makePayload();
  const error = { code: "ADAPTER_CONNECT_FAILED", message: "down" };

  it("moves idle → running → success → running → error and keeps the previous payload", () => {
    let state = inspectionReducer(initialState, { type: "RUN_START", runId: 1 });
    expect(state).toMatchObject({ status: "running", runId: 1 });
    state = inspectionReducer(state, { type: "RUN_SUCCESS", runId: 1, payload });
    expect(state).toMatchObject({ status: "success", payload });
    state = inspectionReducer(state, { type: "RUN_START", runId: 2 });
    state = inspectionReducer(state, { type: "RUN_ERROR", runId: 2, error });
    expect(state).toMatchObject({ status: "error", error, payload });
  });

  it("ignores results from stale runs", () => {
    let state = inspectionReducer(initialState, { type: "RUN_START", runId: 1 });
    state = inspectionReducer(state, { type: "RUN_START", runId: 2 });
    expect(inspectionReducer(state, { type: "RUN_SUCCESS", runId: 1, payload })).toBe(state);
    expect(inspectionReducer(state, { type: "RUN_ERROR", runId: 1, error })).toBe(state);
  });

  it("clears the error on a new run and on LOAD_PAYLOAD", () => {
    const errored = { ...initialState, status: "error" as const, error };
    expect(inspectionReducer(errored, { type: "RUN_START", runId: 3 }).error).toBeUndefined();
    expect(inspectionReducer(errored, { type: "LOAD_PAYLOAD", payload })).toMatchObject({
      status: "success",
      payload,
      error: undefined,
    });
  });
});
