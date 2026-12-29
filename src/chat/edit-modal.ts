import { App, Modal } from 'obsidian';
import { t } from '../i18n';
import { createButton } from '../utils/ui-primitives';

let editModalSequence = 0;

export class EditMessageModal extends Modal {
  private originalContent: string;
  private onSave: (editedText: string) => void;

  constructor(app: App, originalContent: string, onSave: (editedText: string) => void) {
    super(app);
    this.originalContent = originalContent;
    this.onSave = onSave;
  }

  onOpen(): void {
    this.setTitle(t('editMessageTitle'));
    const { contentEl } = this;
    contentEl.addClass('superpower-inside-edit-modal');

    const field = contentEl.createDiv({ cls: 'superpower-inside-edit-modal-field' });
    const inputId = `superpower-inside-edit-message-${++editModalSequence}`;
    const label = field.createEl('label', {
      cls: 'superpower-inside-edit-modal-label',
      text: t('chatQuestionLabel'),
    });
    label.htmlFor = inputId;

    const textarea = field.createEl('textarea', {
      cls: 'superpower-inside-edit-modal-textarea',
      attr: {
        rows: '6',
      },
    });
    textarea.id = inputId;
    textarea.value = this.originalContent;
    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        this.submit(textarea);
      }
    });

    const btnRow = contentEl.createDiv({
      cls: 'superpower-inside-edit-modal-buttons',
    });

    createButton(btnRow, {
      label: t('cancel'),
      variant: 'secondary',
      onClick: () => this.close(),
    });

    createButton(btnRow, {
      label: t('sendButton'),
      variant: 'primary',
      onClick: () => this.submit(textarea),
    });

    textarea.focus();
    textarea.setSelectionRange(this.originalContent.length, this.originalContent.length);
  }

  private submit(textarea: HTMLTextAreaElement): void {
    const trimmed = textarea.value.trim();
    if (!trimmed) return;
    this.onSave(trimmed);
    this.close();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
