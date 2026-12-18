import { App, Modal, setIcon } from 'obsidian';
import { t } from './i18n';
import type { ProviderStrategyKey } from './settings';

export interface ProviderPickerOption {
  strategy: ProviderStrategyKey;
  label: string;
  description: string;
  icon: string;
  recommended?: boolean;
  /** 선택 시 프로필에 저장할 base URL 프리셋입니다. */
  baseUrl?: string;
  /** 선택 시 프로필 이름 프리셋입니다. */
  profileName?: string;
}

/**
 * 새 연결을 만들기 전에 기본 제공 프로바이더를 한 열 목록으로 보여줍니다.
 * 선택만 담당하고 저장·검증은 설정 화면의 기존 경로가 이어받습니다.
 */
export class ProviderPickerModal extends Modal {
  constructor(
    app: App,
    private readonly options: readonly ProviderPickerOption[],
    private readonly onChoose: (option: ProviderPickerOption) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl, modalEl } = this;
    contentEl.addClass('superpower-inside-provider-picker-modal');
    modalEl.addClass('superpower-inside-provider-picker-modal-root');
    this.setTitle(t('providerAddTitle'));
    const list = contentEl.createDiv({ cls: 'superpower-inside-provider-picker-list' });
    let firstButton: HTMLButtonElement | null = null;
    for (const option of this.options) {
      const button = list.createEl('button', {
        cls: 'superpower-inside-provider-picker-option',
        attr: {
          type: 'button',
          'aria-label': option.description ? `${option.label}. ${option.description}` : option.label,
          title: option.description || option.label,
        },
      });
      const icon = button.createSpan({ cls: 'superpower-inside-provider-picker-icon' });
      setIcon(icon, option.icon);
      const copy = button.createSpan({ cls: 'superpower-inside-provider-picker-copy' });
      copy.createSpan({
        cls: 'superpower-inside-provider-picker-name',
        text: option.label,
      });
      if (option.recommended) {
        copy.createSpan({
          cls: 'superpower-inside-provider-picker-badge is-recommended',
          text: t('providerPickerRecommended'),
        });
      }
      const chevron = button.createSpan({
        cls: 'superpower-inside-provider-picker-chevron',
      });
      setIcon(chevron, 'chevron-right');
      chevron.setAttribute('aria-hidden', 'true');
      button.addEventListener('click', () => {
        this.close();
        this.onChoose(option);
      });
      if (option.recommended) firstButton = button;
    }
    window.setTimeout(() => {
      (firstButton ?? list.querySelector<HTMLButtonElement>('button'))?.focus();
    }, 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
