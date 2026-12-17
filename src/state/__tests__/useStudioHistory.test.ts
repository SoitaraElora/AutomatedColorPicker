import { describe, expect, it } from 'vitest';
import {
  applyRedo,
  applyUndo,
  createInitialHistoryState,
  EMPTY_STUDIO_SNAPSHOT,
  MAX_HISTORY_STEPS,
  pushHistorySnapshot,
  type StudioSnapshot,
} from '../useStudioHistory.ts';

function makeSnapshot(strength: number, note = ''): StudioSnapshot {
  return {
    ...EMPTY_STUDIO_SNAPSHOT,
    globalNotes: note,
    gradientMaps: {
      L_1: {
        enabled: true,
        stops: [
          { id: 's1', position: 0, hex: '#221118' },
          { id: 's2', position: 1, hex: '#F2C4D0' },
        ],
        interpolation: 'oklab',
        grayscaleMode: 'luma709',
        strength,
        preserveLuminance: false,
      },
    },
  };
}

describe('Studio Undo / Redo history engine', () => {
  it('supports multi-step undo and redo across discrete edits with labels', () => {
    let state = createInitialHistoryState(EMPTY_STUDIO_SNAPSHOT);
    state = pushHistorySnapshot(state, '新建渐变映射', makeSnapshot(1.0, '初始'));
    state = pushHistorySnapshot(state, '一键套用全部渐变', makeSnapshot(0.8, '已套用'));
    state = pushHistorySnapshot(state, '编辑整体备注', makeSnapshot(0.8, '喜欢深一点线稿'));

    expect(state.past).toHaveLength(3);
    expect(state.future).toHaveLength(0);

    const u1 = applyUndo(state);
    expect(u1.undoneLabel).toBe('编辑整体备注');
    expect(u1.next.present.globalNotes).toBe('已套用');
    expect(u1.next.future).toHaveLength(1);

    const u2 = applyUndo(u1.next);
    expect(u2.undoneLabel).toBe('一键套用全部渐变');
    expect(u2.next.present.gradientMaps['L_1'].strength).toBe(1.0);

    const u3 = applyUndo(u2.next);
    expect(u3.undoneLabel).toBe('新建渐变映射');
    expect(Object.keys(u3.next.present.gradientMaps)).toHaveLength(0);

    const r1 = applyRedo(u3.next);
    expect(r1.redoneLabel).toBe('新建渐变映射');
    expect(r1.next.present.gradientMaps['L_1'].strength).toBe(1.0);

    // Pushing a fresh edit after undo clears future branch cleanly
    const branched = pushHistorySnapshot(r1.next, '改调色盘色号', makeSnapshot(0.5, '新分支'));
    expect(branched.future).toHaveLength(0);
    expect(branched.present.globalNotes).toBe('新分支');
  });

  it('coalesces continuous slider drags into a single undo step', () => {
    let state = createInitialHistoryState(makeSnapshot(1.0));
    state = pushHistorySnapshot(state, '调节映射混合强度', makeSnapshot(0.85), false);
    state = pushHistorySnapshot(state, '调节映射混合强度', makeSnapshot(0.65), true);
    state = pushHistorySnapshot(state, '调节映射混合强度', makeSnapshot(0.4), true);

    expect(state.past).toHaveLength(1);
    expect(state.present.gradientMaps['L_1'].strength).toBe(0.4);

    // One single Undo jumps straight back to pre-drag 1.0!
    const undone = applyUndo(state);
    expect(undone.undoneLabel).toBe('调节映射混合强度');
    expect(undone.next.present.gradientMaps['L_1'].strength).toBe(1.0);
  });

  it('enforces MAX_HISTORY_STEPS memory cap cleanly', () => {
    let state = createInitialHistoryState(EMPTY_STUDIO_SNAPSHOT);
    for (let i = 1; i <= MAX_HISTORY_STEPS + 15; i++) {
      state = pushHistorySnapshot(state, `步骤 ${i}`, makeSnapshot(1, `note-${i}`));
    }
    expect(state.past).toHaveLength(MAX_HISTORY_STEPS);
    expect(state.past[state.past.length - 1].label).toBe(`步骤 ${MAX_HISTORY_STEPS + 15}`);
  });
});
