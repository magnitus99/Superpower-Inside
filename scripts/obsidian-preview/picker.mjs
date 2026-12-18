import { ProviderPickerModal } from '../../src/provider-picker-modal';
import { buildProviderPickerOptions } from '../../src/settings';
import { t } from '../../src/i18n';
import { auditContrast, describeContrastFailures } from './settings.mjs';

export async function mountProviderPicker({ app }) {
  const modal = new ProviderPickerModal(app, buildProviderPickerOptions(), () => {});
  modal.open();
  await new Promise((done) => setTimeout(done, 80));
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
  const rows = [...modal.contentEl.querySelectorAll('.superpower-inside-provider-picker-option')];
  check(rows.length === buildProviderPickerOptions().length, '전체 선택지');
  check(!modal.contentEl.querySelector('.superpower-inside-provider-picker-detail'), '설명 숨김');
  check(
    rows.every(
      (row) =>
        Boolean(row.querySelector('.superpower-inside-provider-picker-icon svg')) &&
        Boolean(row.querySelector('.superpower-inside-provider-picker-name')) &&
        Boolean(row.querySelector('.superpower-inside-provider-picker-chevron svg')),
    ),
    '행 구성',
  );
  check(
    rows.some((row) => row.querySelector('.superpower-inside-provider-picker-badge.is-recommended')),
    '기본 선택지 표시',
  );
  check(
    rows.every(
      (row) =>
        row.getBoundingClientRect().right <= root.getBoundingClientRect().right + 1,
    ),
    '행 가로 넘침 없음',
  );
  check(root.scrollWidth <= root.clientWidth + 1, '모달 가로 넘침 없음');
  const failures = auditContrast(root);
  check(
    failures.length === 0,
    `텍스트 대비 ${failures.length}건${failures.length > 0 ? ` · ${describeContrastFailures(failures)}` : ''}`,
  );
  check(document.activeElement === rows[0], '기본 선택지 포커스');
  return checks;
}
