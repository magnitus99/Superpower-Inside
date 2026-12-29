import { App, MarkdownRenderer, Component } from 'obsidian';
import { t } from '../i18n';
import { createButton } from '../utils/ui-primitives';
import { setIconButtonLabel } from '../utils/icon-button';

/**
 * Markdown 콘텐츠를 지정한 HTMLElement에 렌더링합니다.
 * Obsidian MarkdownRenderer API 래퍼입니다.
 */
export async function renderMarkdownToElement(
  app: App,
  el: HTMLElement,
  content: string,
  sourcePath: string,
  component: Component,
): Promise<void> {
  el.empty();
  el.addClass('markdown-rendered');
  await MarkdownRenderer.render(app, content, el, sourcePath, component);
}

/** 렌더된 마크다운의 코드 블록과 넓은 표를 블록 안에서만 조작할 수 있게 감쌉니다. */
export function enhanceMarkdownContent(container: HTMLElement): void {
  enhanceCodeBlocks(container);
  enhanceTableBlocks(container);
}

/**
 * 렌더링된 마크다운 컨테이너 내의 코드 블록을 감싸고 복사 버튼을 추가합니다.
 * 각 <pre><code> 쌍을 .superpower-inside-code-block-wrapper 로 감싸고,
 * 우측 상단에 복사 버튼을 배치합니다.
 */
export function enhanceCodeBlocks(container: HTMLElement): void {
  const codeBlocks = container.querySelectorAll('pre > code');
  for (const codeEl of Array.from(codeBlocks)) {
    const preEl = codeEl.parentElement;
    if (!preEl || preEl.parentElement?.classList.contains('superpower-inside-code-block-wrapper')) {
      continue;
    }

    const wrapper = container.ownerDocument.createElement('div');
    wrapper.className = 'superpower-inside-code-block-wrapper';
    preEl.parentNode?.insertBefore(wrapper, preEl);
    wrapper.appendChild(preEl);

    const copyBtn = createButton(wrapper, {
      label: t('copyCode'),
      variant: 'ghost',
      className: 'superpower-inside-code-copy-btn',
    });
    copyBtn.addEventListener('click', () => {
      const code = codeEl.textContent ?? '';
      void navigator.clipboard.writeText(code).then(() => {
        setIconButtonLabel(copyBtn, t('copied'));
        window.setTimeout(() => setIconButtonLabel(copyBtn, t('copyCode')), 1500);
      });
    });
  }
}

/** 넓은 표가 답변 폭을 늘리지 않도록 표만 가로 스크롤 블록 안에 둡니다. */
export function enhanceTableBlocks(container: HTMLElement): void {
  for (const table of Array.from(container.querySelectorAll('table'))) {
    if (table.parentElement?.classList.contains('superpower-inside-table-scroll')) continue;
    const wrapper = container.ownerDocument.createElement('div');
    wrapper.className = 'superpower-inside-table-scroll';
    wrapper.setAttribute('tabindex', '0');
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', t('markdownTableRegion'));
    table.parentNode?.insertBefore(wrapper, table);
    wrapper.appendChild(table);
  }
}
