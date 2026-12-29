import { Notice } from 'obsidian';
import { t } from '../i18n';
import { formatUserFacingError } from './user-facing-error';
import { isDomInstance } from './dom';
import type { RefreshBus, RefreshDomain } from './refresh-bus';

// ── 타입 ────────────────────────────────────────────────────────────

/** 새로고침 동작의 현재 상태 */
export type RefreshState = 'idle' | 'loading' | 'success' | 'error';

/** 액션 실행 결과 */
export interface RefreshResult {
  status: 'success' | 'partial' | 'error';
  detail?: string;
}

/** RefreshAction 생성 옵션 */
export interface RefreshActionOptions {
  /** 실제 새로고침을 수행하는 비동기 함수. AbortSignal을 받아 취소 가능해야 함. */
  action: (signal: AbortSignal) => Promise<RefreshResult>;
  /** 로딩 중 버튼 텍스트 (기본값: "새로고침 중...") */
  loadingText?: string;
  /** 성공 시 표시할 Notice 메시지. false면 Notice를 띄우지 않음 */
  successNotice?: string | false;
  /** 실패 시 표시할 Notice 메시지. false면 Notice를 띄우지 않음 */
  errorNotice?: string | false;
  /** 연속 클릭 방지 throttle (ms). 기본값 300 */
  throttleMs?: number;
  /** 타임아웃 (ms). 기본값 30000. 0이면 타임아웃 없음 */
  timeoutMs?: number;
  /** spinner CSS 클래스. 버튼에 추가/제거됨 */
  spinnerClass?: string;
  /** idle 상태로 돌아갈 때 버튼 텍스트를 원래대로 복원할지 여부 */
  restoreText?: boolean;
  /** 완료 결과를 연결된 화면에 전달할 공통 버스 */
  refreshBus?: Pick<RefreshBus, 'emit'>;
  /** 결과를 발행할 화면 도메인 */
  refreshDomains?: readonly RefreshDomain[];
}
// ── 기본값 ──────────────────────────────────────────────────────────

const DEFAULT_OPTIONS: Required<
  Omit<RefreshActionOptions, 'action' | 'refreshBus' | 'refreshDomains'>
> = {
  loadingText: '',
  successNotice: false,
  errorNotice: false,
  throttleMs: 300,
  timeoutMs: 30_000,
  spinnerClass: 'spinning',
  restoreText: true,
};

// ── RefreshAction 클래스 ────────────────────────────────────────────

/**
 * 새로고침 버튼의 상태 관리와 실행을 캡슐화합니다.
 *
 * - throttle: 연속 클릭 시 일정 시간 내 최초 한 번만 실행
 * - AbortController: 이전 실행 중인 작업을 새 요청으로 취소
 * - UI 피드백: 로딩 애니메이션, 버튼 비활성화, Notice 알림
 */
export class RefreshAction {
  private readonly opts: Required<
    Omit<RefreshActionOptions, 'action' | 'refreshBus' | 'refreshDomains'>
  > &
    Pick<RefreshActionOptions, 'action' | 'refreshBus' | 'refreshDomains'>;

  private state: RefreshState = 'idle';
  private abortController: AbortController | null = null;
  private throttleTimer: number | null = null;
  private timeoutTimer: number | null = null;
  private originalText = '';
  private btn: HTMLElement | null = null;

  private readonly getLabelElement = (): {
    textContent?: string | null;
    setText?(text: string): void;
  } | null => {
    if (!this.btn) return null;
    const query = (
      this.btn as unknown as {
        querySelector?: (selector: string) => unknown;
      }
    ).querySelector;
    const label = query?.call(this.btn, '.superpower-inside-button-label');
    if (typeof label !== 'object' || label === null || !('textContent' in label)) return null;
    return label as { textContent?: string | null; setText?(text: string): void };
  };

  private readButtonText(): string {
    const label = this.getLabelElement();
    if (label) return label.textContent ?? '';
    return this.btn?.textContent ?? '';
  }

  private writeButtonText(text: string): void {
    const label = this.getLabelElement();
    if (label) {
      if (typeof label.setText === 'function') label.setText(text);
      else label.textContent = text;
      return;
    }
    if (this.btn && this.isButton(this.btn)) {
      (this.btn as HTMLButtonElement).setText(text);
    }
  }

  constructor(options: RefreshActionOptions) {
    this.opts = {
      ...DEFAULT_OPTIONS,
      ...options,
      loadingText: options.loadingText ?? t('refreshing'),
    };
  }

  /** 버튼이 HTMLButtonElement인지 확인하고, 테스트 mock에서는 duck-typing으로 보완합니다. */
  private isButton(el: HTMLElement | null): boolean {
    if (!el) return false;
    if (typeof HTMLButtonElement !== 'undefined' && isDomInstance(el, HTMLButtonElement)) {
      return true;
    }
    return 'disabled' in el && 'textContent' in el;
  }

  /** 현재 상태 */
  getState(): RefreshState {
    return this.state;
  }

  /** 버튼에 연결하고 click 이벤트를 바인딩합니다. */
  attach(btn: HTMLElement): void {
    this.detach();
    this.btn = btn;
    this.originalText = this.isButton(btn) ? this.readButtonText() : '';

    btn.addEventListener('click', this.handleClick);
  }

  /** 버튼 연결을 해제하고 내부 리소스를 정리합니다. */
  detach(): void {
    if (this.btn) {
      this.btn.removeEventListener('click', this.handleClick);
      this.btn = null;
    }
    this.cleanup();
  }

  /** 외부에서 수동 실행 (버튼 클릭 없이) */
  async execute(): Promise<RefreshResult> {
    return this.run();
  }

  // ── private ───────────────────────────────────────────────────────

  private readonly handleClick = (): void => {
    if (this.opts.throttleMs > 0) {
      if (this.throttleTimer !== null) return;
      this.throttleTimer = window.setTimeout(() => {
        this.throttleTimer = null;
      }, this.opts.throttleMs);
    }
    void this.run();
  };

  private async run(): Promise<RefreshResult> {
    // 이전 실행 중인 작업 취소
    if (this.state === 'loading') {
      this.abort();
      // abort() 호출만으로는 AbortError가 비동기로 처리되므로,
      // 상태를 idle로 직접 초기화하여 즉시 재실행 가능하게 함
      this.resetButton();
    }

    if (this.state === 'loading') {
      return { status: 'error', detail: t('refreshAlreadyRunning') };
    }

    this.abortController = new AbortController();

    // 타임아웃 설정
    if (this.opts.timeoutMs > 0) {
      this.timeoutTimer = window.setTimeout(() => {
        this.abort();
      }, this.opts.timeoutMs);
    }

    this.transition('loading');

    try {
      const result = await this.opts.action(this.abortController.signal);
      this.transition(result.status === 'error' ? 'error' : 'success');
      this.emitRefresh(result);

      if (result.status !== 'error' && this.opts.successNotice !== false) {
        const msg = this.opts.successNotice || this.getDefaultSuccessMessage(result);
        if (msg) new Notice(msg, 3000);
      }
      if (result.status === 'error' && this.opts.errorNotice !== false) {
        const msg =
          this.opts.errorNotice ||
          t('refreshFailedWithMessage', { message: result.detail ?? t('autoSaveUnknownError') });
        new Notice(msg, 5000);
      }

      return result;
    } catch (err) {
      if (
        (typeof DOMException !== 'undefined' &&
          err instanceof DOMException &&
          err.name === 'AbortError') ||
        (typeof err === 'object' && err !== null && 'name' in err && err.name === 'AbortError')
      ) {
        this.transition('idle');
        const result = { status: 'error', detail: t('refreshCancelled') } as const;
        this.emitRefresh(result);
        return result;
      }
      const msg = formatUserFacingError(err);
      this.transition('error');
      const result = { status: 'error', detail: msg } as const;
      this.emitRefresh(result);
      if (this.opts.errorNotice !== false) {
        const notice = this.opts.errorNotice || t('refreshFailedWithMessage', { message: msg });
        new Notice(notice, 5000);
      }
      return result;
    } finally {
      this.clearTimeoutTimer();
      this.abortController = null;
    }
  }

  private emitRefresh(result: RefreshResult): void {
    const domains = this.opts.refreshDomains;
    if (!this.opts.refreshBus || !domains || domains.length === 0) return;
    for (const domain of domains) {
      this.opts.refreshBus.emit(domain, result);
    }
  }
  private abort(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.clearTimeoutTimer();
  }

  private clearTimeoutTimer(): void {
    if (this.timeoutTimer !== null) {
      window.clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  private transition(next: RefreshState): void {
    this.state = next;
    if (!this.btn) return;

    if (next === 'loading') {
      if (this.isButton(this.btn)) {
        (this.btn as HTMLButtonElement).disabled = true;
      }
      if (this.opts.spinnerClass) {
        this.btn.addClass(this.opts.spinnerClass);
      }
      if (this.opts.loadingText && this.isButton(this.btn)) {
        this.originalText = this.readButtonText();
        this.writeButtonText(this.opts.loadingText);
      }
    } else if (next === 'idle') {
      this.resetButton();
    } else {
      // success / error → 잠시 후 idle로
      this.resetButton();
    }
  }

  private resetButton(): void {
    if (!this.btn) return;
    if (this.isButton(this.btn)) {
      (this.btn as HTMLButtonElement).disabled = false;
    }
    if (this.opts.spinnerClass) {
      this.btn.removeClass(this.opts.spinnerClass);
    }
    if (this.opts.restoreText && this.originalText && this.isButton(this.btn)) {
      this.writeButtonText(this.originalText);
    }
    this.state = 'idle';
  }

  /** 내부 리소스 정리 (detach 시 호출) */
  private cleanup(): void {
    this.abort();
    if (this.throttleTimer !== null) {
      window.clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    if (this.btn) {
      this.resetButton();
    }
  }

  private getDefaultSuccessMessage(result: RefreshResult): string | null {
    if (result.status === 'success') return t('refreshComplete');
    if (result.status === 'partial' && result.detail) return result.detail;
    return null;
  }
}
