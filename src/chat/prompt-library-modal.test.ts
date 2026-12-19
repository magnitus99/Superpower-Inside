import { describe, expect, it, vi } from 'vitest';
import {
  ExclusiveAsyncAction,
  focusPromptModalTarget,
  getSharedPromptModalAction,
  getPromptModalTabTarget,
  resolvePromptModalSelection,
} from './prompt-library-modal-state';

describe('프롬프트 보관함 모달 상태', () => {
  it('저장 중 다른 변경을 시작하지 않고 실패 종료 후에만 다음 변경을 허용한다', async () => {
    const action = new ExclusiveAsyncAction();
    let releaseFirst: (() => void) | undefined;
    const firstFinished = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const state = { value: '초기' };

    const first = action.tryRun(async () => {
      state.value = '임시 변경';
      await firstFinished;
      state.value = '롤백';
    });
    const skipped = await action.tryRun(() => {
      state.value = '경쟁한 성공';
      return Promise.resolve();
    });

    expect(skipped).toBe(false);
    expect(state.value).toBe('임시 변경');
    releaseFirst?.();
    await first;

    const accepted = await action.tryRun(() => {
      state.value = '최종 성공';
      return Promise.resolve();
    });
    expect(accepted).toBe(true);
    expect(state.value).toBe('최종 성공');
  });

  it('같은 plugin의 여러 모달은 하나의 변경 잠금을 공유한다', async () => {
    const owner = {};
    const firstModalAction = getSharedPromptModalAction(owner);
    const secondModalAction = getSharedPromptModalAction(owner);
    let releaseFirst: (() => void) | undefined;
    const firstFinished = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const transitions: boolean[] = [];
    const unsubscribe = secondModalAction.subscribe((running) => transitions.push(running));

    const first = firstModalAction.tryRun(() => firstFinished);
    await expect(secondModalAction.tryRun(() => Promise.resolve())).resolves.toBe(false);
    releaseFirst?.();
    await first;
    unsubscribe();

    expect(firstModalAction).toBe(secondModalAction);
    expect(transitions).toEqual([false, true, false]);
  });

  it('다른 모달에서 현재 항목이 삭제되면 활성 항목으로 선택을 복구한다', () => {
    expect(
      resolvePromptModalSelection(
        'deleted-prompt',
        'active-prompt',
        ['default-prompt', 'active-prompt'],
        'default-prompt',
      ),
    ).toBe('active-prompt');
    expect(
      resolvePromptModalSelection(
        'deleted-prompt',
        'missing-active',
        ['default-prompt', 'remaining-prompt'],
        'default-prompt',
      ),
    ).toBe('default-prompt');
  });

  it('변경 작업이 예외로 끝나도 잠금을 해제한다', async () => {
    const action = new ExclusiveAsyncAction();

    await expect(action.tryRun(() => Promise.reject(new Error('저장 실패')))).rejects.toThrow(
      '저장 실패',
    );

    expect(action.isRunning).toBe(false);
    await expect(action.tryRun(() => Promise.resolve())).resolves.toBe(true);
  });

  it('재렌더 후 새로 생성된 제어에 포커스를 복원한다', () => {
    const replacement = { focus: vi.fn(), isConnected: true };
    const querySelector = vi.fn(() => replacement);
    const root = { querySelector } as unknown as HTMLElement;

    expect(focusPromptModalTarget(root, 'titleInput')).toBe(true);
    expect(querySelector).toHaveBeenCalledWith('[data-prompt-focus="titleInput"]:not([disabled])');
    expect(replacement.focus).toHaveBeenCalledOnce();
  });

  it('포커스가 비활성 제어에서 사라져도 다음 Tab을 모달 안으로 되돌린다', () => {
    const first = {} as HTMLElement;
    const middle = {} as HTMLElement;
    const last = {} as HTMLElement;
    const outside = {} as HTMLElement;
    const focusable = [first, middle, last];

    expect(getPromptModalTabTarget(focusable, outside, false)).toBe(first);
    expect(getPromptModalTabTarget(focusable, outside, true)).toBe(last);
    expect(getPromptModalTabTarget(focusable, last, false)).toBe(first);
    expect(getPromptModalTabTarget(focusable, first, true)).toBe(last);
    expect(getPromptModalTabTarget(focusable, middle, false)).toBeNull();
  });
});
