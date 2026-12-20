import { Modal, Notice, type App } from 'obsidian';
import { t } from '../i18n';
import { createButton } from '../utils/ui-primitives';
import { setIconButtonLabel } from '../utils/icon-button';
import { saveAnswerNote } from './persistence';
import type { ChatMessageWithMeta } from './types';

let saveAnswerModalSequence = 0;

/** 저장 위치는 이번 작업에만 적용하고 실패 시 입력과 답변을 보존합니다. */
export class SaveAnswerModal extends Modal {
  constructor(
    app: App,
    private readonly message: ChatMessageWithMeta,
    private readonly folder: string,
    private readonly title: string,
    private readonly returnFocus: HTMLButtonElement,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(t('messageNewNoteAction'));
    const root = this.contentEl;
    root.addClass('superpower-inside-save-answer');
    root.createDiv({
      cls: 'superpower-inside-save-answer-detail',
      text: t('answerNoteSaveDetail'),
    });
    const form = root.createEl('form');
    const statusId = `superpower-inside-save-answer-status-${++saveAnswerModalSequence}`;
    const nameLabel = form.createEl('label', { text: t('answerNoteName') });
    const nameId = `${statusId}-name`;
    nameLabel.htmlFor = nameId;
    const name = form.createEl('input', {
      type: 'text',
      attr: { required: '', id: nameId, 'aria-describedby': statusId },
    });
    name.value = this.title;
    const folderLabel = form.createEl('label', { text: t('answerNoteFolder') });
    const folderId = `${statusId}-folder`;
    folderLabel.htmlFor = folderId;
    const folder = form.createEl('select', {
      attr: { id: folderId, 'aria-describedby': statusId },
    });
    folder.createEl('option', { text: t('answerNoteVaultRoot'), value: '' });
    for (const item of this.app.vault.getAllFolders()) {
      if (item.isRoot()) continue;
      folder.createEl('option', { text: item.path, value: item.path });
    }
    if (this.folder && !this.app.vault.getAbstractFileByPath(this.folder)) {
      folder.createEl('option', { text: this.folder, value: this.folder });
    }
    folder.value = this.folder;
    const status = form.createDiv({ attr: { role: 'status', 'aria-live': 'polite' } });
    status.id = statusId;
    const actions = form.createDiv({ cls: 'superpower-inside-save-answer-actions' });
    const cancel = createButton(actions, {
      label: t('cancel'),
      variant: 'secondary',
      onClick: () => this.close(),
    });
    const save = createButton(actions, {
      label: t('answerNoteSaveAction'),
      variant: 'primary',
      type: 'submit',
    });
    let saving = false;
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (saving || !form.reportValidity()) return;
      saving = true;
      name.disabled = folder.disabled = save.disabled = cancel.disabled = true;
      setIconButtonLabel(save, t('answerNoteSaving'));
      void saveAnswerNote(this.app.vault, this.message, folder.value, name.value)
        .then((file) => {
          if (!root.isConnected) {
            new Notice(t('savedAsNewNoteNotice', { path: file.path }));
            return;
          }
          cancel.disabled = false;
          status.setText(t('savedAsNewNoteNotice', { path: file.path }));
          setIconButtonLabel(save, t('answerNoteSaved'));
          save.removeClass('is-primary');
          save.addClass('is-secondary');
          setIconButtonLabel(cancel, t('closeLabel'));
          const open = createButton(actions, {
            label: t('answerNoteOpen'),
            variant: 'primary',
          });
          open.addEventListener('click', () => {
            void this.app.workspace
              .getLeaf(false)
              .openFile(file)
              .then(() => this.close())
              .catch((error: unknown) => {
                status.setText(
                  t('sourceOpenFailedNotice', {
                    message: error instanceof Error ? error.message : String(error),
                  }),
                );
              });
          });
          open.focus();
        })
        .catch((error: unknown) => {
          if (!root.isConnected) {
            new Notice(
              t('savedAsNewNoteFailedNotice', {
                message: error instanceof Error ? error.message : String(error),
              }),
            );
            return;
          }
          saving = false;
          name.disabled = folder.disabled = save.disabled = cancel.disabled = false;
          setIconButtonLabel(save, t('answerNoteSaveAction'));
          status.setText(
            t('savedAsNewNoteFailedNotice', {
              message: error instanceof Error ? error.message : String(error),
            }),
          );
          save.focus();
        });
    });
    name.focus();
    name.select();
  }

  onClose(): void {
    this.contentEl.empty();
    if (this.returnFocus.isConnected) this.returnFocus.focus({ preventScroll: true });
  }
}
