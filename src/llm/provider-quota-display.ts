import { formatNumber, getLanguage, t } from '../i18n';
import { summarizeProviderQuotaRust } from '../core/rust-core';
import type { ProviderProfileConfig } from '../settings';
import type { ProviderQuotaState } from './provider-quota-service';
import type { ProviderQuotaSummary } from './provider-quota-types';

/** 설정 연결 행과 채팅 모델 선택 옆이 공유하는 한도 표시 클래스입니다. */
export const PROVIDER_QUOTA_DISPLAY_CLASS = 'superpower-inside-provider-quota';

interface QuotaDisplay {
  text: string;
  description: string;
  status: 'loading' | 'ready' | 'unavailable' | 'unsupported' | 'disabled' | 'not-applicable';
}

/** 천 단위 구분자를 유지하면서 부동소수 잔차와 표시 자릿수를 정리합니다. */
function formatQuotaNumber(
  value: number,
  options: { minimumFractionDigits?: number; maximumFractionDigits?: number } = {},
): string {
  if (!Number.isFinite(value)) return formatNumber(value);
  const maximum = options.maximumFractionDigits ?? 2;
  const minimum = options.minimumFractionDigits ?? 0;
  const rounded = Number(value.toFixed(maximum));
  const [integer, fraction = ''] = formatNumber(Math.abs(rounded)).split('.');
  const padded = fraction.padEnd(minimum, '0');
  return `${rounded < 0 ? '-' : ''}${integer}${padded ? `.${padded}` : ''}`;
}

function periodText(summary: ProviderQuotaSummary): string {
  if (summary.duration) {
    const { value, unit } = summary.duration;
    const options: Intl.NumberFormatOptions = {
      unit,
      unitDisplay: 'long',
      maximumFractionDigits: 20,
    };
    options.style = 'unit';
    return new Intl.NumberFormat(getLanguage(), options).format(value);
  }
  switch (summary.window?.period) {
    case 'session':
      return t('quotaPeriodSession');
    case 'week':
      return t('quotaPeriodWeek');
    case 'month':
      return t('quotaPeriodMonth');
    default:
      return t('quotaPeriodUnknown');
  }
}

/** 두 화면은 같은 Rust 요약과 번역을 사용하며 네트워크·타이머를 만들지 않습니다. */
export function getProviderQuotaDisplay(
  profile: ProviderProfileConfig,
  state: ProviderQuotaState | undefined,
): QuotaDisplay {
  if (!profile.enabled || state?.status === 'disabled')
    return { text: t('quotaDisabled'), description: t('quotaDisabled'), status: 'disabled' };
  if (
    profile.strategy === 'openAICompatible' ||
    state?.status === 'unsupported' ||
    (state?.status === 'unavailable' && state.reason === 'endpoint')
  ) {
    return {
      text: t('quotaUnsupported'),
      description: t('quotaUnsupportedDesc'),
      status: 'unsupported',
    };
  }
  if (state?.status === 'not-applicable')
    return {
      text: t('quotaNotApplicable'),
      description: t('quotaNotApplicable'),
      status: 'not-applicable',
    };
  if (!state || state.status === 'loading')
    return { text: t('quotaLoading'), description: t('quotaLoading'), status: 'loading' };
  if (state.status === 'ready') {
    const summary = summarizeProviderQuotaRust(state.snapshot);
    if (summary) {
      const parts: string[] = [];
      if (summary.window)
        parts.push(
          t('quotaRemaining', {
            period: periodText(summary),
            remaining: formatQuotaNumber(summary.window.remainingPercent),
          }),
        );
      for (const credit of summary.credits) {
        if (credit.unlimited === true) parts.push(t('quotaCreditsUnlimited'));
        else if (credit.remaining !== undefined)
          parts.push(
            t(credit.unit === 'USD' ? 'quotaCreditsUsd' : 'quotaCreditsCount', {
              remaining:
                credit.unit === 'USD'
                  ? formatQuotaNumber(credit.remaining, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })
                  : formatQuotaNumber(credit.remaining),
            }),
          );
      }
      if (parts.length)
        return { text: parts.join(' · '), description: parts.join(' · '), status: 'ready' };
    }
  }
  return {
    text: t('quotaUnavailable'),
    description:
      state.status === 'unavailable' && state.reason === 'authentication'
        ? t('quotaAuthentication')
        : t('quotaUnavailable'),
    status: 'unavailable',
  };
}

/** 두 화면이 같은 클래스·live 계약으로 한도 표시 요소를 만듭니다. */
export function createProviderQuotaDisplay(parent: HTMLElement): HTMLElement {
  return parent.createSpan({
    cls: PROVIDER_QUOTA_DISPLAY_CLASS,
    attr: { 'aria-live': 'polite', 'aria-atomic': 'true' },
  });
}

export function renderProviderQuota(
  element: HTMLElement,
  profile: ProviderProfileConfig,
  state: ProviderQuotaState | undefined,
): void {
  const display = getProviderQuotaDisplay(profile, state);
  if (element.textContent !== display.text) element.setText(display.text);
  element.dataset.quotaStatus = display.status;
  element.setAttribute('title', display.description);
  element.setAttribute('aria-label', display.description);
}
