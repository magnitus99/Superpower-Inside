import { App, Modal } from 'obsidian';
import { t } from './i18n';
import type { ProviderStrategyKey } from './settings';
import { createListRow } from './utils/ui-primitives';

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
 * 새 연결을 만들기 전에 기본 제공 프로바이더를 목록 행으로 보여줍니다.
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
      const row = createListRow(list, {
        icon: option.icon,
        title: option.label,
        badge: option.recommended ? t('providerPickerRecommended') : undefined,
        onClick: () => {
          this.close();
          this.onChoose(option);
        },
      });
      if (option.recommended) row.badgeEl?.addClass('is-recommended');
      if (!firstButton) firstButton = row.main as HTMLButtonElement;
    }
    window.setTimeout(() => {
      if (modalEl.isConnected) firstButton?.focus();
    }, 0);
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
