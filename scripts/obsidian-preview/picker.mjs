import { ProviderPickerModal } from '../../src/provider-picker-modal';
import { buildProviderPickerOptions } from '../../src/settings';
import { t } from '../../src/i18n';
import { auditContrast, describeContrastFailures } from './settings.mjs';

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export async function mountProviderPicker({ app }) {
  const modal = new ProviderPickerModal(app, buildProviderPickerOptions(), () => {});
  modal.open();
  await wait(80);
  return modal;
}

export async function checkProviderPicker({ modal }) {
  const checks = [];
  const check = (condition, name) => {
    if (!condition) throw new Error(`프로바이더 선택 검수 실패: ${name}`);
    checks.push(name);
  };
  const root = modal.modalEl;
  check(root.classList.contains('superpower-inside-provider-picker-modal-root'), '모달 루트');
  check(modal.titleEl.textContent === t('providerAddTitle'), '모달 제목');
  check(
    Boolean(root.querySelector('.modal-header-button, .modal-close-button')),
    '모달 닫기',
  );
  const options = buildProviderPickerOptions();
  const rows = [...modal.contentEl.querySelectorAll('.superpower-inside-list-row')];
  const buttons = [...modal.contentEl.querySelectorAll('.superpower-inside-list-row-button')];
  check(
    rows.length === options.length && buttons.length === options.length,
    '전체 선택지',
  );
  check(
    buttons.every((button) => button.tagName === 'BUTTON' && button.getAttribute('type') === 'button'),
    '선택지 버튼',
  );
  check(!modal.contentEl.querySelector('.superpower-inside-list-row-subtitle'), '설명 문단 없음');
  check(
    buttons.every((button, index) => {
      const option = options[index];
      return (
        Boolean(button.querySelector('.superpower-inside-list-row-icon svg')) &&
        button.querySelector('.superpower-inside-list-row-title')?.textContent === option.label &&
        Boolean(button.querySelector('.superpower-inside-list-row-chevron svg')) &&
        !(button.textContent ?? '').includes(option.description)
      );
    }),
    '행 구성·설명 숨김',
  );
  const badges = [...modal.contentEl.querySelectorAll('.superpower-inside-list-row-badge')];
  check(
    badges.length === options.filter((option) => option.recommended).length,
    '단일 배지',
  );
  check(
    badges.every(
      (badge) =>
        badge.classList.contains('is-recommended') &&
        badge.textContent === t('providerPickerRecommended'),
    ),
    '기본 선택지 표시',
  );
  check(
    buttons.every(
      (row) => row.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1,
    ),
    '행 가로 넘침 없음',
  );
  check(root.scrollWidth <= root.clientWidth + 1, '모달 가로 넘침 없음');
  const failures = auditContrast(root);
  check(
    failures.length === 0,
    `텍스트 대비 ${failures.length}건${failures.length > 0 ? ` · ${describeContrastFailures(failures)}` : ''}`,
  );
  check(document.activeElement === buttons[0], '첫 선택지 포커스');

  // 선택 콜백·닫힘·포커스 복귀와 Escape 닫힘을 별도 모달로 검수한 뒤, 스크린샷용 모달을 다시 엽니다.
  const trigger = document.createElement('button');
  trigger.textContent = t('providerAddTitle');
  document.body.append(trigger);
  trigger.focus();
  modal.close();

  let chosen = null;
  const selection = new ProviderPickerModal(modal.app, options, (option) => {
    chosen = option;
  });
  selection.open();
  await wait(60);
  const selectionButtons = [
    ...selection.contentEl.querySelectorAll('.superpower-inside-list-row-button'),
  ];
  check(
    selectionButtons.length === options.length &&
      document.activeElement === selectionButtons[0],
    '재연 첫 선택지 포커스',
  );
  selectionButtons[2]?.click();
  check(
    chosen === options[2] && !selection.containerEl.isConnected,
    '선택 콜백·닫힘',
  );
  check(document.activeElement === trigger, '선택 후 포커스 복귀');

  const escape = new ProviderPickerModal(modal.app, options, () => {});
  escape.open();
  await wait(60);
  check(
    document.activeElement === escape.contentEl.querySelector('.superpower-inside-list-row-button'),
    'Escape 전 첫 행 포커스',
  );
  document.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  check(!escape.containerEl.isConnected, 'Escape 닫힘');
  check(document.activeElement === trigger, 'Escape 포커스 복귀');
  trigger.remove();

  const finalModal = new ProviderPickerModal(modal.app, options, () => {});
  finalModal.open();
  await wait(80);
  check(
    Boolean(document.querySelector('.superpower-inside-provider-picker-modal-root')),
    '최종 모달 표시',
  );
  return checks;
}
