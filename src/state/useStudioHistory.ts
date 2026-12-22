import { useCallback, useEffect, useRef, useState } from 'react';
import type { BlendMode } from 'ag-psd';
import type { CustomLayerSpec, PaintOperation } from '../core/paint/paintTypes.ts';
import type {
  ColorPart,
  GradientMapConfig,
  IgnoredRegion,
  LayerSemanticTag,
  MissingColorCluster,
} from '../core/types.ts';

/**
 * Serializable creative workspace snapshot tracked by Undo / Redo.
 * Keeps binary PSD/image blobs outside history so 60 snapshots take < 1 MB RAM on iPad.
 */
export interface StudioSnapshot {
  readonly parts: readonly ColorPart[];
  readonly missingColors: readonly MissingColorCluster[];
  readonly ignoredRegions: readonly IgnoredRegion[];
  readonly globalNotes: string;
  readonly gradientMaps: Record<string, GradientMapConfig>;
  readonly visibilityOverrides: Record<string, boolean>;
  readonly blendModeOverrides: Record<string, BlendMode>;
  readonly opacityOverrides: Record<string, number>;
  readonly clippingOverrides: Record<string, boolean>;
  readonly layerTags: Record<string, LayerSemanticTag>;
  readonly customLayers: readonly CustomLayerSpec[];
  readonly layerOrderOverride: readonly string[] | null;
  readonly layerPaintOps: Record<string, readonly PaintOperation[]>;
}

export const EMPTY_STUDIO_SNAPSHOT: StudioSnapshot = {
  parts: [],
  missingColors: [],
  ignoredRegions: [],
  globalNotes: '',
  gradientMaps: {},
  visibilityOverrides: {},
  blendModeOverrides: {},
  opacityOverrides: {},
  clippingOverrides: {},
  layerTags: {},
  customLayers: [],
  layerOrderOverride: null,
  layerPaintOps: {},
};

export interface HistoryEntry {
  readonly label: string;
  readonly snapshot: StudioSnapshot;
}

export interface HistoryState {
  readonly past: readonly HistoryEntry[];
  readonly present: StudioSnapshot;
  readonly future: readonly HistoryEntry[];
}

export interface EditOptions {
  /** Merge consecutive rapid edits sharing the same key (sliders, color picker, text typing) into 1 undo step */
  readonly coalesceKey?: string;
  readonly coalesceMs?: number;
}

export const MAX_HISTORY_STEPS = 60;

export function createInitialHistoryState(
  initial: StudioSnapshot = EMPTY_STUDIO_SNAPSHOT,
): HistoryState {
  return {
    past: [],
    present: initial,
    future: [],
  };
}

/**
 * Pure helper: pushes a new present snapshot onto HistoryState, enforcing max depth.
 */
export function pushHistorySnapshot(
  state: HistoryState,
  label: string,
  nextPresent: StudioSnapshot,
  coalesceIntoLast = false,
): HistoryState {
  if (nextPresent === state.present) {
    return state;
  }
  if (coalesceIntoLast && state.past.length > 0) {
    // Keep the original pre-gesture snapshot at the top of `past` and only advance `present`
    const updatedPast = [
      ...state.past.slice(0, -1),
      { ...state.past[state.past.length - 1], label },
    ];
    return {
      past: updatedPast,
      present: nextPresent,
      future: [],
    };
  }
  const nextPast = [...state.past, { label, snapshot: state.present }];
  const trimmedPast =
    nextPast.length > MAX_HISTORY_STEPS
      ? nextPast.slice(nextPast.length - MAX_HISTORY_STEPS)
      : nextPast;
  return {
    past: trimmedPast,
    present: nextPresent,
    future: [],
  };
}

export function applyUndo(state: HistoryState): {
  readonly next: HistoryState;
  readonly undoneLabel: string | null;
} {
  if (state.past.length === 0) {
    return { next: state, undoneLabel: null };
  }
  const previous = state.past[state.past.length - 1];
  return {
    undoneLabel: previous.label,
    next: {
      past: state.past.slice(0, -1),
      present: previous.snapshot,
      future: [{ label: previous.label, snapshot: state.present }, ...state.future].slice(
        0,
        MAX_HISTORY_STEPS,
      ),
    },
  };
}

export function applyRedo(state: HistoryState): {
  readonly next: HistoryState;
  readonly redoneLabel: string | null;
} {
  if (state.future.length === 0) {
    return { next: state, redoneLabel: null };
  }
  const upcoming = state.future[0];
  return {
    redoneLabel: upcoming.label,
    next: {
      past: [...state.past, { label: upcoming.label, snapshot: state.present }].slice(
        -MAX_HISTORY_STEPS,
      ),
      present: upcoming.snapshot,
      future: state.future.slice(1),
    },
  };
}

interface ActiveTransaction {
  readonly label: string;
  readonly startSnapshot: StudioSnapshot;
}

interface LastCoalesceMeta {
  readonly key: string;
  readonly timestamp: number;
}

/**
 * React hook providing Procreate-style Undo/Redo with both:
 * 1. Explicit drag transactions (`beginTransaction` / `commitTransaction`) for 60fps stop & slider drags.
 * 2. Automatic time-window coalescing (`coalesceKey`) for color wheels, range inputs, and note typing.
 */
export function useStudioHistory(initial: StudioSnapshot = EMPTY_STUDIO_SNAPSHOT) {
  const [history, setHistory] = useState<HistoryState>(() => createInitialHistoryState(initial));
  const stateRef = useRef<HistoryState>(history);

  useEffect(() => {
    stateRef.current = history;
  }, [history]);

  const activeTxRef = useRef<ActiveTransaction | null>(null);
  const lastCoalesceRef = useRef<LastCoalesceMeta | null>(null);

  const applyEdit = useCallback(
    (
      label: string,
      updater: (prev: StudioSnapshot) => StudioSnapshot,
      options?: EditOptions,
    ) => {
      setHistory((prev) => {
        const nextPresent = updater(prev.present);
        if (nextPresent === prev.present) {
          return prev;
        }

        // Inside an active pointer drag transaction: update live preview without pushing intermediate frames
        if (activeTxRef.current) {
          const nextState = {
            ...prev,
            present: nextPresent,
          };
          stateRef.current = nextState;
          return nextState;
        }

        const now = Date.now();
        const key = options?.coalesceKey;
        const windowMs = options?.coalesceMs ?? 750;
        const shouldCoalesce = Boolean(
          key &&
            lastCoalesceRef.current &&
            lastCoalesceRef.current.key === key &&
            now - lastCoalesceRef.current.timestamp <= windowMs &&
            prev.past.length > 0,
        );

        lastCoalesceRef.current = key ? { key, timestamp: now } : null;
        const nextState = pushHistorySnapshot(prev, label, nextPresent, shouldCoalesce);
        stateRef.current = nextState;
        return nextState;
      });
    },
    [],
  );

  const beginTransaction = useCallback((label: string) => {
    lastCoalesceRef.current = null;
    if (!activeTxRef.current) {
      activeTxRef.current = {
        label,
        startSnapshot: stateRef.current.present,
      };
    }
  }, []);

  const commitTransaction = useCallback(() => {
    const tx = activeTxRef.current;
    activeTxRef.current = null;
    if (!tx) return;

    setHistory((prev) => {
      if (prev.present === tx.startSnapshot) {
        return prev;
      }
      const nextPast = [...prev.past, { label: tx.label, snapshot: tx.startSnapshot }];
      const trimmedPast =
        nextPast.length > MAX_HISTORY_STEPS
          ? nextPast.slice(nextPast.length - MAX_HISTORY_STEPS)
          : nextPast;
      return {
        past: trimmedPast,
        present: prev.present,
        future: [],
      };
    });
  }, []);

  const undo = useCallback((): string | null => {
    activeTxRef.current = null;
    lastCoalesceRef.current = null;
    const { next, undoneLabel } = applyUndo(stateRef.current);
    if (undoneLabel !== null) {
      stateRef.current = next;
      setHistory(next);
    }
    return undoneLabel;
  }, []);

  const redo = useCallback((): string | null => {
    activeTxRef.current = null;
    lastCoalesceRef.current = null;
    const { next, redoneLabel } = applyRedo(stateRef.current);
    if (redoneLabel !== null) {
      stateRef.current = next;
      setHistory(next);
    }
    return redoneLabel;
  }, []);

  const resetHistory = useCallback((nextPresent: StudioSnapshot) => {
    activeTxRef.current = null;
    lastCoalesceRef.current = null;
    const fresh = createInitialHistoryState(nextPresent);
    stateRef.current = fresh;
    setHistory(fresh);
  }, []);

  const lastPast = history.past[history.past.length - 1] ?? null;
  const nextFuture = history.future[0] ?? null;

  return {
    present: history.present,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    undoCount: history.past.length,
    redoCount: history.future.length,
    undoLabel: lastPast?.label ?? null,
    redoLabel: nextFuture?.label ?? null,
    applyEdit,
    beginTransaction,
    commitTransaction,
    undo,
    redo,
    resetHistory,
  };
}
