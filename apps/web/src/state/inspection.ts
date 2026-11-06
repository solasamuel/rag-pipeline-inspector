import { useCallback, useEffect, useReducer, useRef } from "react";
import { emptyStreamProgress, payloadFromProgress, reduceStream } from "@rpi/shared";
import type {
  InspectionPayload,
  InspectionStreamEvent,
  QueryRequest,
  StreamProgress,
} from "@rpi/shared";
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
  /** Set while a streamed run is still arriving; payload is then provisional. */
  stream?: StreamProgress;
  error?: RunError;
}

export type InspectionAction =
  | { type: "RUN_START"; runId: number }
  | { type: "RUN_EVENT"; runId: number; event: InspectionStreamEvent }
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
      return {
        ...state,
        status: "running",
        runId: action.runId,
        error: undefined,
        stream: undefined,
      };
    case "LOAD_PAYLOAD":
      return {
        ...state,
        status: "success",
        payload: action.payload,
        error: undefined,
        stream: undefined,
      };
  }
  // Results from superseded runs are ignored.
  if (action.runId !== state.runId) return state;
  switch (action.type) {
    case "RUN_EVENT": {
      const stream = reduceStream(state.stream ?? emptyStreamProgress(), action.event);
      // Keep showing the previous run until the new one has chunks and a prompt to show.
      return { ...state, stream, payload: payloadFromProgress(stream) ?? state.payload };
    }
    case "RUN_SUCCESS":
      return { ...state, status: "success", payload: action.payload, stream: undefined };
    case "RUN_ERROR":
      return { ...state, status: "error", error: action.error, stream: undefined };
    case "RUN_CANCEL":
      return { ...state, status: state.payload ? "success" : "idle", stream: undefined };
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

/**
 * Runs queries against the API; a new run aborts the one in flight. `onComplete` is told about
 * each run that finishes, but not about payloads loaded with `load`.
 */
export function useInspectionRunner(
  api: ApiClient,
  onComplete?: (payload: InspectionPayload) => void,
) {
  const [state, dispatch] = useReducer(inspectionReducer, initialState);
  const controller = useRef<AbortController | undefined>(undefined);
  const nextRunId = useRef(0);
  const completed = useRef(onComplete);
  useEffect(() => {
    completed.current = onComplete;
  });

  const run = useCallback(
    async (request: QueryRequest) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      const runId = ++nextRunId.current;
      dispatch({ type: "RUN_START", runId });
      try {
        const payload = api.queryStream
          ? await api.queryStream(
              request,
              (event) => {
                if (!current.signal.aborted) dispatch({ type: "RUN_EVENT", runId, event });
              },
              current.signal,
            )
          : await api.query(request, current.signal);
        if (!current.signal.aborted) {
          dispatch({ type: "RUN_SUCCESS", runId, payload });
          completed.current?.(payload);
        }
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

  /** Shows a saved payload, abandoning any run in flight. */
  const load = useCallback((payload: InspectionPayload) => {
    controller.current?.abort();
    nextRunId.current++;
    dispatch({ type: "LOAD_PAYLOAD", payload });
  }, []);

  return { state, run, cancel, load };
}
