export interface ChatVariantNavLabels {
  prev: string;
  next: string;
  position: string;
}

export interface ChatVariantNavOptions {
  total: number;
  activeIndex: number;
  labels: ChatVariantNavLabels;
  setIcon: (element: HTMLElement, icon: string) => void;
  onSwitch: (targetIndex: number) => void;
}

/** 재생성 버전 이동(‹ N/M ›) 컨트롤. 변형이 2개 미만이면 아무것도 만들지 않는다. */
export function renderChatVariantNav(container: HTMLElement, options: ChatVariantNavOptions): void {
  if (options.total < 2) return;
  const nav = container.createDiv({ cls: 'superpower-inside-chat-variant-nav' });
  const createNavButton = (
    icon: string,
    label: string,
    targetIndex: number,
    disabled: boolean,
  ): HTMLButtonElement => {
    const button = nav.createEl('button', {
      cls: 'superpower-inside-icon-button is-ghost superpower-inside-chat-variant-nav-button',
      attr: { type: 'button', 'aria-label': label, title: label },
    });
    const iconEl = button.createSpan({
      cls: 'superpower-inside-button-icon',
      attr: { 'aria-hidden': 'true' },
    });
    options.setIcon(iconEl, icon);
    button.disabled = disabled;
    button.addEventListener('click', () => options.onSwitch(targetIndex));
    return button;
  };
  createNavButton('chevron-left', options.labels.prev, options.activeIndex - 1, options.activeIndex <= 0);
  nav.createSpan({
    cls: 'superpower-inside-chat-variant-nav-position',
    text: options.labels.position,
  });
  createNavButton(
    'chevron-right',
    options.labels.next,
    options.activeIndex + 1,
    options.activeIndex >= options.total - 1,
  );
}
