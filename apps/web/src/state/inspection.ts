import { useCallback, useReducer, useRef } from "react";
import type { InspectionPayload, QueryRequest } from "@rpi/shared";
import { ApiError } from "../api/client";
import type { ApiClient } from "../api/client";

export interface RunError {
  code: string;
  message: string;
  hint?: string;
  requestId?: string;
}

export interface InspectionState {
  status: "idle" | "running" | "success" | "error";
  runId: number;
  payload?: InspectionPayload;
  error?: RunError;
}

export type InspectionAction =
  | { type: "RUN_START"; runId: number }
  | { type: "RUN_SUCCESS"; runId: number; payload: InspectionPayload }
  | { type: "RUN_ERROR"; runId: number; error: RunError }
  | { type: "RUN_CANCEL"; runId: number }
  | { type: "LOAD_PAYLOAD"; payload: InspectionPayload };

export const initialState: InspectionState = { status: "idle", runId: 0 };

export function inspectionReducer(
  state: InspectionState,
  action: InspectionAction,
): InspectionState {
  switch (action.type) {
    case "RUN_START":
      return { ...state, status: "running", runId: action.runId, error: undefined };
    case "LOAD_PAYLOAD":
      return { ...state, status: "success", payload: action.payload, error: undefined };
  }
  // Results from superseded runs are ignored.
  if (action.runId !== state.runId) return state;
  switch (action.type) {
    case "RUN_SUCCESS":
      return { ...state, status: "success", payload: action.payload };
    case "RUN_ERROR":
      return { ...state, status: "error", error: action.error };
    case "RUN_CANCEL":
      return { ...state, status: state.payload ? "success" : "idle" };
  }
}

export function toRunError(error: unknown): RunError {
  if (error instanceof ApiError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.hint ? { hint: error.hint } : {}),
      ...(error.requestId ? { requestId: error.requestId } : {}),
    };
  }
  return { code: "UNEXPECTED_ERROR", message: (error as Error)?.message ?? String(error) };
}

/** Runs queries against the API; a new run aborts the one in flight. */
export function useInspectionRunner(api: ApiClient) {
  const [state, dispatch] = useReducer(inspectionReducer, initialState);
  const controller = useRef<AbortController | undefined>(undefined);
  const nextRunId = useRef(0);

  const run = useCallback(
    async (request: QueryRequest) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      const runId = ++nextRunId.current;
      dispatch({ type: "RUN_START", runId });
      try {
        const payload = await api.query(request, current.signal);
        if (!current.signal.aborted) dispatch({ type: "RUN_SUCCESS", runId, payload });
      } catch (error) {
        if (!current.signal.aborted)
          dispatch({ type: "RUN_ERROR", runId, error: toRunError(error) });
      }
    },
    [api],
  );

  const cancel = useCallback(() => {
    controller.current?.abort();
    dispatch({ type: "RUN_CANCEL", runId: nextRunId.current });
  }, []);

  return { state, run, cancel };
}
