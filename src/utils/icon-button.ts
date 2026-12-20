import { setIcon } from 'obsidian';

export const ICON_BUTTON_ICON_CLASS = 'superpower-inside-button-icon';
export const ICON_BUTTON_LABEL_CLASS = 'superpower-inside-button-label';

export interface IconButtonContent {
  iconEl: HTMLElement;
  labelEl: HTMLElement;
}

export function applyIconButtonContent(
  button: HTMLElement,
  icon: string,
  label = '',
  options: { iconClassName?: string; labelClassName?: string } = {},
): IconButtonContent {
  button.empty();
  button.dataset.icon = icon;
  const iconEl = button.createSpan({
    cls: [ICON_BUTTON_ICON_CLASS, options.iconClassName].filter(Boolean).join(' '),
  });
  setIcon(iconEl, icon);
  const labelEl = button.createSpan({
    cls: [ICON_BUTTON_LABEL_CLASS, options.labelClassName].filter(Boolean).join(' '),
    text: label,
  });
  return { iconEl, labelEl };
}

export function refreshIconButtonIcon(button: HTMLElement, icon?: string): void {
  const name = icon ?? button.dataset.icon;
  if (!name) return;
  button.dataset.icon = name;
  const iconEl = button.querySelector<HTMLElement>(`.${ICON_BUTTON_ICON_CLASS}`);
  if (iconEl) setIcon(iconEl, name);
}

export function setIconButtonLabel(button: HTMLElement, label: string): boolean {
  const labelEl = button.querySelector<HTMLElement>(`.${ICON_BUTTON_LABEL_CLASS}`);
  if (!labelEl) return false;
  labelEl.setText(label);
  return true;
}
