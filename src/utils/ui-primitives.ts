import { setIcon } from 'obsidian';
import { applyIconButtonContent } from './icon-button';

/** 상태 밴드·상태 행의 톤. 색만이 아니라 마크 모양으로도 구분합니다. */
export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger';

/** 일반 버튼의 시각 변형. */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost';

/** 아이콘 버튼의 시각 변형. */
export type IconButtonVariant = 'secondary' | 'ghost';

const STATUS_TONES: readonly StatusTone[] = ['neutral', 'success', 'warning', 'danger'];

function joinClasses(...values: ReadonlyArray<string | undefined | null | false>): string {
  return values.filter((value): value is string => Boolean(value)).join(' ');
}

export interface SectionOptions {
  icon: string;
  title: string;
  description?: string;
  action?: HTMLElement;
}

export interface SectionElements {
  root: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
}

/** 섹션: 아이콘 + 제목 + 선택 설명과 헤더 액션 1개, 아래에 본문 컨테이너. */
export function createSection(parent: HTMLElement, options: SectionOptions): SectionElements {
  const root = parent.createEl('section', { cls: 'superpower-inside-section' });
  const header = root.createDiv({ cls: 'superpower-inside-section-header' });
  const iconEl = header.createSpan({
    cls: 'superpower-inside-section-icon',
    attr: { 'aria-hidden': 'true' },
  });
  setIcon(iconEl, options.icon);
  const copy = header.createDiv({ cls: 'superpower-inside-section-copy' });
  copy.createSpan({ cls: 'superpower-inside-section-title', text: options.title });
  if (options.description) {
    copy.createSpan({
      cls: 'superpower-inside-section-description',
      text: options.description,
    });
  }
  if (options.action) {
    const action = header.createDiv({ cls: 'superpower-inside-section-action' });
    action.appendChild(options.action);
  }
  const body = root.createDiv({ cls: 'superpower-inside-section-body' });
  return { root, header, body };
}

export interface RowOptions {
  label?: string;
  description?: string;
  control?: HTMLElement;
  value?: string;
  action?: HTMLElement;
  onClick?: () => void;
  ariaLabel?: string;
}

export interface RowElements {
  root: HTMLElement;
  main: HTMLElement;
  control: HTMLElement;
  labelEl: HTMLElement | null;
  descriptionEl: HTMLElement | null;
  valueEl: HTMLElement | null;
}

/** 행: 왼쪽 라벨·설명과 오른쪽 값 열(값·제어·행동). onClick이 있으면 전체 행 버튼을 씁니다. */
export function createRow(parent?: HTMLElement, options: RowOptions = {}): RowElements {
  const host = parent ?? createDiv();
  const root = options.onClick
    ? host.createEl('button', {
        cls: 'superpower-inside-row superpower-inside-row-button',
        attr: {
          type: 'button',
          ...(options.ariaLabel ? { 'aria-label': options.ariaLabel } : {}),
        },
      })
    : host.createDiv({ cls: 'superpower-inside-row' });
  if (options.onClick) root.addEventListener('click', options.onClick);
  const main = root.createDiv({ cls: 'superpower-inside-row-main' });
  const labelEl = options.label
    ? main.createSpan({ cls: 'superpower-inside-row-label', text: options.label })
    : null;
  const descriptionEl = options.description
    ? main.createSpan({
        cls: 'superpower-inside-row-description',
        text: options.description,
      })
    : null;
  const control = root.createDiv({ cls: 'superpower-inside-row-control' });
  const valueEl = options.value
    ? control.createSpan({ cls: 'superpower-inside-row-value', text: options.value })
    : null;
  if (options.control) control.appendChild(options.control);
  if (options.action) control.appendChild(options.action);
  return { root, main, control, labelEl, descriptionEl, valueEl };
}

export interface DisclosureOptions {
  id: string;
  title: string;
  summary?: string;
  description?: string;
  defaultOpen?: boolean;
  onToggle?: (open: boolean) => void;
  buttonClassName?: string;
  rootClassName?: string;
  className?: string;
  /** 오른쪽 값 클러스터(값·상태·chevron)를 같은 값 열에 정렬합니다. */
  valueCluster?: boolean;
}

export interface DisclosureElements {
  root: HTMLElement;
  button: HTMLButtonElement;
  panel: HTMLElement;
  valueEl: HTMLElement | null;
  setOpen(open: boolean, options?: { silent?: boolean }): void;
  isOpen(): boolean;
}

/** 펼침 행: 버튼에 aria-expanded·aria-controls를 두고 접힌 패널은 포커스 순서에서 제외합니다. */
export function createDisclosure(
  parent: HTMLElement,
  options: DisclosureOptions,
): DisclosureElements {
  const root = parent.createDiv({
    cls: joinClasses('superpower-inside-disclosure', options.rootClassName, options.className),
  });
  const button = root.createEl('button', {
    cls: joinClasses('superpower-inside-disclosure-button', options.buttonClassName),
    attr: {
      type: 'button',
      'aria-expanded': 'false',
      'aria-controls': options.id,
    },
  });
  const copy = button.createSpan({ cls: 'superpower-inside-disclosure-copy' });
  copy.createSpan({ cls: 'superpower-inside-disclosure-title', text: options.title });
  if (options.summary) {
    copy.createSpan({
      cls: 'superpower-inside-disclosure-summary',
      text: options.summary,
    });
  }
  if (options.description) {
    copy.createSpan({
      cls: 'superpower-inside-disclosure-description',
      text: options.description,
    });
  }
  let valueEl: HTMLElement | null = null;
  let iconHost: HTMLElement = button;
  if (options.valueCluster) {
    const valueWrap = button.createSpan({ cls: 'superpower-inside-disclosure-value' });
    valueEl = valueWrap.createSpan({ cls: 'superpower-inside-disclosure-value-content' });
    iconHost = valueWrap;
  }
  const iconEl = iconHost.createSpan({
    cls: 'superpower-inside-disclosure-icon',
    attr: { 'aria-hidden': 'true' },
  });
  setIcon(iconEl, 'chevron-right');
  const panel = root.createDiv({
    cls: 'superpower-inside-disclosure-panel is-collapsed',
    attr: { id: options.id },
  });

  let open = false;
  const applyOpen = (next: boolean): void => {
    open = next;
    root.toggleClass('is-open', open);
    button.setAttribute('aria-expanded', String(open));
    panel.toggleClass('is-collapsed', !open);
    panel.inert = !open;
  };
  applyOpen(options.defaultOpen === true);

  const setOpen = (next: boolean, setOptions: { silent?: boolean } = {}): void => {
    applyOpen(next);
    if (!setOptions.silent) options.onToggle?.(next);
  };

  button.addEventListener('click', () => {
    applyOpen(!open);
    options.onToggle?.(open);
  });

  return { root, button, panel, valueEl, setOpen, isOpen: () => open };
}

export interface ToneStatusOptions {
  tone: StatusTone;
  text: string;
  className?: string;
}

export interface ToneStatusElements {
  root: HTMLElement;
  textEl: HTMLElement;
  setTone(tone: StatusTone): void;
  setText(text: string): void;
}

/** 상태 표시: 6px 톤 마크 + 본문색 문구. 문구 전체를 톤 색으로 칠하지 않습니다. */
export function createToneStatus(
  parent: HTMLElement,
  options: ToneStatusOptions,
): ToneStatusElements {
  const root = parent.createSpan({
    cls: joinClasses('superpower-inside-tone-status', `is-${options.tone}`, options.className),
  });
  const textEl = root.createSpan({
    cls: 'superpower-inside-tone-status-text',
    text: options.text,
  });
  const setTone = (tone: StatusTone): void => {
    for (const candidate of STATUS_TONES) {
      root.toggleClass(`is-${candidate}`, candidate === tone);
    }
  };
  const setText = (text: string): void => {
    textEl.setText(text);
  };
  return { root, textEl, setTone, setText };
}

export interface StatusBandOptions {
  tone: StatusTone;
  headline: string;
  meta?: string;
  detail?: string;
  action?: HTMLElement;
  live?: boolean;
}

export interface StatusBandElements {
  root: HTMLElement;
  mark: HTMLElement;
  headlineEl: HTMLElement;
  metaEl: HTMLElement;
  detailEl: HTMLElement;
  setTone(tone: StatusTone): void;
  setHeadline(text: string): void;
  setMeta(text: string | null): void;
  setDetail(text: string | null): void;
}

/** 상태 밴드: 톤 마크 + 헤드라인 + 선택 meta·상세 + 선택 주 행동 1개. */
export function createStatusBand(
  parent: HTMLElement,
  options: StatusBandOptions,
): StatusBandElements {
  const root = parent.createDiv({
    cls: `superpower-inside-status-band is-${options.tone}`,
  });
  const mark = root.createSpan({
    cls: 'superpower-inside-status-band-mark',
    attr: { 'aria-hidden': 'true' },
  });
  const body = root.createDiv({ cls: 'superpower-inside-status-band-body' });
  const headlineEl = body.createDiv({
    cls: 'superpower-inside-status-band-headline',
    text: options.headline,
  });
  if (options.live) headlineEl.setAttribute('aria-live', 'polite');
  const metaEl = body.createDiv({
    cls: 'superpower-inside-status-band-meta',
    text: options.meta ?? '',
  });
  metaEl.hidden = !options.meta;
  const detailEl = body.createDiv({
    cls: 'superpower-inside-status-band-detail',
    text: options.detail ?? '',
  });
  detailEl.hidden = !options.detail;
  if (options.action) {
    const action = root.createDiv({ cls: 'superpower-inside-status-band-action' });
    action.appendChild(options.action);
  }

  const setTone = (tone: StatusTone): void => {
    for (const candidate of STATUS_TONES) {
      root.toggleClass(`is-${candidate}`, candidate === tone);
    }
  };
  const setHeadline = (text: string): void => {
    headlineEl.setText(text);
  };
  const setMeta = (text: string | null): void => {
    metaEl.setText(text ?? '');
    metaEl.hidden = text === null || text === '';
  };
  const setDetail = (text: string | null): void => {
    detailEl.setText(text ?? '');
    detailEl.hidden = text === null || text === '';
  };

  return {
    root,
    mark,
    headlineEl,
    metaEl,
    detailEl,
    setTone,
    setHeadline,
    setMeta,
    setDetail,
  };
}

export interface TabItem {
  id: string;
  label: string;
}

export interface TabsOptions {
  ariaLabel: string;
  tabs: readonly TabItem[];
  activeId: string;
  tabIdPrefix: string;
  panelIdPrefix: string;
  onSelect?: (id: string) => void;
}

export interface TabsElements {
  root: HTMLElement;
  tabs: Map<string, HTMLButtonElement>;
  setActive(id: string): void;
  getActive(): string;
}

/** 수평 탭: roving tabindex와 방향키·Home·End 선택 이동을 제공합니다. */
export function createTabs(parent: HTMLElement, options: TabsOptions): TabsElements {
  const root = parent.createDiv({
    cls: 'superpower-inside-tabs',
    attr: { role: 'tablist', 'aria-label': options.ariaLabel },
  });
  const tabs = new Map<string, HTMLButtonElement>();
  const entries: Array<{ id: string; button: HTMLButtonElement }> = [];
  let activeId = options.tabs.some((tab) => tab.id === options.activeId)
    ? options.activeId
    : (options.tabs[0]?.id ?? '');

  const applyActive = (id: string): void => {
    if (!tabs.has(id)) return;
    activeId = id;
    for (const [tabId, button] of tabs) {
      const selected = tabId === id;
      button.toggleClass('is-active', selected);
      button.setAttribute('aria-selected', String(selected));
      button.setAttribute('tabindex', selected ? '0' : '-1');
    }
  };

  const selectFromUser = (id: string): void => {
    applyActive(id);
    tabs.get(id)?.focus();
    options.onSelect?.(id);
  };

  for (const tab of options.tabs) {
    const selected = tab.id === activeId;
    const button = root.createEl('button', {
      cls: joinClasses('superpower-inside-tab', selected ? 'is-active' : undefined),
      attr: {
        type: 'button',
        role: 'tab',
        id: `${options.tabIdPrefix}${tab.id}`,
        'aria-controls': `${options.panelIdPrefix}${tab.id}`,
        'aria-selected': String(selected),
        tabindex: selected ? '0' : '-1',
      },
      text: tab.label,
    });
    tabs.set(tab.id, button);
    entries.push({ id: tab.id, button });
  }

  entries.forEach((entry, index) => {
    entry.button.addEventListener('click', () => {
      selectFromUser(entry.id);
    });
    entry.button.addEventListener('keydown', (event: KeyboardEvent) => {
      if (entries.length === 0) return;
      let nextIndex: number;
      switch (event.key) {
        case 'ArrowRight':
          nextIndex = (index + 1) % entries.length;
          break;
        case 'ArrowLeft':
          nextIndex = (index - 1 + entries.length) % entries.length;
          break;
        case 'Home':
          nextIndex = 0;
          break;
        case 'End':
          nextIndex = entries.length - 1;
          break;
        default:
          return;
      }
      const next = entries[nextIndex];
      if (!next) return;
      event.preventDefault();
      selectFromUser(next.id);
    });
  });

  return {
    root,
    tabs,
    setActive: applyActive,
    getActive: () => activeId,
  };
}

export interface ListRowOptions {
  icon?: string;
  title: string;
  subtitle?: string;
  badge?: string;
  trailing?: string;
  action?: HTMLElement;
  onClick?: () => void;
  ariaLabel?: string;
}

export interface ListRowElements {
  root: HTMLElement;
  main: HTMLElement;
  titleEl: HTMLElement;
  badgeEl: HTMLElement | null;
  subtitleEl: HTMLElement | null;
  trailingEl: HTMLElement | null;
  interactive: boolean;
}

/** 목록 행: 아이콘·제목·부제와 선택 상태·값, 별도 행동은 버튼 밖에 둡니다. */
export function createListRow(parent: HTMLElement, options: ListRowOptions): ListRowElements {
  const root = parent.createDiv({ cls: 'superpower-inside-list-row' });
  const onClick = options.onClick;
  const interactive = onClick !== undefined;
  let main: HTMLElement;
  if (onClick) {
    const button = root.createEl('button', {
      cls: 'superpower-inside-list-row-button',
      attr: { type: 'button' },
    });
    if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel);
    button.addEventListener('click', () => {
      onClick();
    });
    main = button;
  } else {
    main = root.createDiv({ cls: 'superpower-inside-list-row-main' });
  }
  if (options.icon) {
    const iconEl = main.createSpan({
      cls: 'superpower-inside-list-row-icon',
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(iconEl, options.icon);
  }
  const copy = main.createSpan({ cls: 'superpower-inside-list-row-copy' });
  const titleHost = options.badge
    ? copy.createSpan({ cls: 'superpower-inside-list-row-heading' })
    : copy;
  const titleEl = titleHost.createSpan({
    cls: 'superpower-inside-list-row-title',
    text: options.title,
  });
  const badgeEl = options.badge
    ? titleHost.createSpan({
        cls: 'superpower-inside-list-row-badge',
        text: options.badge,
      })
    : null;
  const subtitleEl = options.subtitle
    ? copy.createSpan({
        cls: 'superpower-inside-list-row-subtitle',
        text: options.subtitle,
      })
    : null;
  const trailingEl = options.trailing
    ? main.createSpan({
        cls: 'superpower-inside-list-row-trailing',
        text: options.trailing,
      })
    : null;
  if (interactive) {
    const chevron = main.createSpan({
      cls: 'superpower-inside-list-row-chevron',
      attr: { 'aria-hidden': 'true' },
    });
    setIcon(chevron, 'chevron-right');
  }
  if (options.action) root.appendChild(options.action);
  return { root, main, titleEl, badgeEl, subtitleEl, trailingEl, interactive };
}

export interface ButtonOptions {
  label: string;
  icon?: string;
  variant?: ButtonVariant;
  onClick?: (event: MouseEvent) => void;
  ariaLabel?: string;
  type?: 'button' | 'submit';
  disabled?: boolean;
  className?: string;
}

/** 일반 버튼: 기본 secondary, 24px 이상 포인터 대상, 라벨 스팬은 action-feedback과 호환됩니다. */
export function createButton(parent: HTMLElement, options: ButtonOptions): HTMLButtonElement {
  const variant = options.variant ?? 'secondary';
  const button = parent.createEl('button', {
    cls: joinClasses('superpower-inside-button', `is-${variant}`, options.className),
    attr: { type: options.type ?? 'button' },
  });
  if (options.icon) {
    applyIconButtonContent(button, options.icon, options.label);
  } else {
    button.createSpan({ cls: 'superpower-inside-button-label', text: options.label });
  }
  if (options.ariaLabel) button.setAttribute('aria-label', options.ariaLabel);
  if (options.onClick) button.addEventListener('click', options.onClick);
  button.disabled = options.disabled ?? false;
  return button;
}

export interface IconButtonOptions {
  icon: string;
  ariaLabel: string;
  label?: string;
  onClick?: (event: MouseEvent) => void;
  variant?: IconButtonVariant;
  title?: string;
  className?: string;
}

/** 아이콘 전용 버튼: aria-label과 선택 툴팁을 제공하고 Lucide setIcon을 씁니다. */
export function createIconButton(
  parent: HTMLElement,
  options: IconButtonOptions,
): HTMLButtonElement {
  const variant = options.variant ?? 'ghost';
  const button = parent.createEl('button', {
    cls: joinClasses('superpower-inside-icon-button', `is-${variant}`, options.className),
    attr: {
      type: 'button',
      'aria-label': options.ariaLabel,
    },
  });
  if (options.title) button.setAttribute('title', options.title);
  applyIconButtonContent(button, options.icon, options.label ?? '');
  if (options.onClick) button.addEventListener('click', options.onClick);
  return button;
}
