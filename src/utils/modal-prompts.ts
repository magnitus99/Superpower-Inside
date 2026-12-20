import { App, Modal } from 'obsidian';
import { t } from '../i18n';
import { createButton } from './ui-primitives';

interface ConfirmOptions {
  confirmText?: string;
  cancelText?: string;
  ctaClass?: string;
}

interface PromptOptions extends ConfirmOptions {
  initialValue?: string;
  placeholder?: string;
}

function isDestructiveCta(ctaClass: string | undefined): boolean {
  if (!ctaClass) return false;
  return /(^|\s)(mod-warning|mod-danger|is-danger)(\s|$)/.test(ctaClass);
}

class ConfirmPromptModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly message: string,
    private readonly options: ConfirmOptions,
    private readonly resolve: (confirmed: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('superpower-inside-confirm-modal');
    contentEl.createDiv({
      cls: 'superpower-inside-confirm-modal-message',
      text: this.message,
    });
    const buttons = contentEl.createDiv({ cls: 'superpower-inside-confirm-modal-buttons' });
    const destructive = isDestructiveCta(this.options.ctaClass);
    const cancelBtn = createButton(buttons, {
      label: this.options.cancelText ?? t('cancel'),
      variant: 'secondary',
      onClick: () => this.finish(false),
    });
    createButton(buttons, {
      label: this.options.confirmText ?? t('confirmLabel'),
      variant: destructive ? 'secondary' : 'primary',
      className: destructive ? 'is-danger' : undefined,
      onClick: () => this.finish(true),
    });
    cancelBtn.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolve(false);
    }
  }

  private finish(confirmed: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(confirmed);
    this.close();
  }
}

class TextPromptModal extends Modal {
  private settled = false;

  constructor(
    app: App,
    private readonly message: string,
    private readonly options: PromptOptions,
    private readonly resolve: (value: string | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.addClass('superpower-inside-text-prompt-modal');
    contentEl.createDiv({
      cls: 'superpower-inside-text-prompt-modal-message',
      text: this.message,
    });
    const input = contentEl.createEl('input', {
      type: 'text',
      cls: 'superpower-inside-text-prompt-modal-input',
      placeholder: this.options.placeholder,
      attr: { 'aria-label': this.message },
    });
    input.value = this.options.initialValue ?? '';
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.finish(input.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.finish(null);
      }
    });
    const buttons = contentEl.createDiv({ cls: 'superpower-inside-text-prompt-modal-buttons' });
    const destructive = isDestructiveCta(this.options.ctaClass);
    createButton(buttons, {
      label: this.options.cancelText ?? t('cancel'),
      variant: 'secondary',
      onClick: () => this.finish(null),
    });
    createButton(buttons, {
      label: this.options.confirmText ?? t('chatSearchButton'),
      variant: destructive ? 'secondary' : 'primary',
      className: destructive ? 'is-danger' : undefined,
      onClick: () => this.finish(input.value),
    });
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.settled) {
      this.settled = true;
      this.resolve(null);
    }
  }

  private finish(value: string | null): void {
    if (this.settled) return;
    this.settled = true;
    this.resolve(value);
    this.close();
  }
}

export function confirmWithModal(
  app: App,
  message: string,
  options: ConfirmOptions = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    new ConfirmPromptModal(app, message, options, resolve).open();
  });
}

export function promptWithModal(
  app: App,
  message: string,
  options: PromptOptions = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    new TextPromptModal(app, message, options, resolve).open();
  });
}
