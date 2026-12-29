import { Modal, Notice, type App, type TFile } from 'obsidian';
import { t } from '../i18n';
import { setIconButtonLabel } from '../utils/icon-button';
import { formatUserFacingError } from '../utils/user-facing-error';
import { createButton } from '../utils/ui-primitives';
import type { LexicalUnreadableDocument } from './lexical-index-service';
import {
  createUnreadableReportFile,
  getUnreadableReasonLabel,
  sortUnreadableDocuments,
} from './unreadable-report';

export interface UnreadableFilesModalOptions {
  getDocuments: () => readonly LexicalUnreadableDocument[];
  returnFocus?: HTMLElement | null;
  onClose?: () => void;
}

let nextUnreadableModalId = 0;

/** 읽을 수 없는 파일의 정확한 목록을 보여 주고 Markdown 보고서 생성을 제공합니다. */
export class UnreadableFilesModal extends Modal {
  private readonly options: UnreadableFilesModalOptions;

  constructor(app: App, options: UnreadableFilesModalOptions) {
    super(app);
    this.options = options;
  }

  onOpen(): void {
    const root = this.contentEl;
    root.addClass('superpower-inside-unreadable-modal');
    this.setTitle(t('unreadableFilesTitle'));
    const documents = sortUnreadableDocuments(this.options.getDocuments());
    const descriptionId = `superpower-inside-unreadable-description-${++nextUnreadableModalId}`;
    root.createDiv({
      cls: 'superpower-inside-unreadable-description',
      text: t('unreadableFilesDescription'),
      attr: { id: descriptionId },
    });
    const scroll = root.createDiv({
      cls: 'superpower-inside-unreadable-scroll',
      attr: {
        role: 'region',
        'aria-label': t('unreadableFilesListLabel'),
        'aria-describedby': descriptionId,
        tabindex: '0',
      },
    });
    if (documents.length === 0) {
      scroll.createDiv({
        cls: 'superpower-inside-unreadable-empty',
        text: t('unreadableFilesEmpty'),
      });
    } else {
      const list = scroll.createEl('ul', { cls: 'superpower-inside-unreadable-list' });
      for (const document of documents) {
        const item = list.createEl('li', { cls: 'superpower-inside-unreadable-row' });
        item.createSpan({
          cls: 'superpower-inside-unreadable-path',
          text: document.path,
        });
        item.createSpan({
          cls: 'superpower-inside-unreadable-reason',
          text: getUnreadableReasonLabel(document.reason),
        });
      }
    }

    const feedback = root.createDiv({ cls: 'superpower-inside-unreadable-feedback' });
    const status = feedback.createDiv({
      cls: 'superpower-inside-unreadable-status',
      attr: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' },
    });
    const statusText = status.createSpan({ cls: 'superpower-inside-unreadable-status-text' });
    const error = feedback.createDiv({
      cls: 'superpower-inside-unreadable-error',
      attr: { role: 'alert', 'aria-live': 'assertive', 'aria-atomic': 'true' },
    });
    error.hidden = true;

    let generatedFile: TFile | null = null;
    let generating = false;
    let createReport = (): Promise<void> => Promise.resolve();
    let openGeneratedReport = (): Promise<void> => Promise.resolve();

    const openButton = createButton(status, {
      label: t('unreadableReportOpen'),
      icon: 'file-text',
      variant: 'secondary',
      className: 'superpower-inside-unreadable-open',
      onClick: () => {
        void openGeneratedReport();
      },
    });
    openButton.hidden = true;

    const actions = root.createDiv({ cls: 'superpower-inside-unreadable-actions' });
    createButton(actions, {
      label: t('closeLabel'),
      variant: 'secondary',
      onClick: () => this.close(),
    });
    const reportButton = createButton(actions, {
      label: t('unreadableReportCreate'),
      icon: 'file-text',
      variant: 'primary',
      className: 'superpower-inside-unreadable-report',
      onClick: () => {
        void createReport();
      },
    });

    const setReportBusy = (busy: boolean): void => {
      generating = busy;
      reportButton.disabled = busy;
      setIconButtonLabel(
        reportButton,
        t(busy ? 'unreadableReportCreating' : 'unreadableReportCreate'),
      );
    };
    const clearMessages = (): void => {
      statusText.setText('');
      openButton.hidden = true;
      error.hidden = true;
      error.setText('');
      generatedFile = null;
    };
    const errorMessage = (cause: unknown): string => formatUserFacingError(cause);
    const showError = (
      key: 'unreadableReportFailed' | 'unreadableReportOpenFailed',
      cause: unknown,
    ): void => {
      if (!root.isConnected) return;
      error.setText(t(key, { message: errorMessage(cause) }));
      error.hidden = false;
    };

    openGeneratedReport = async (): Promise<void> => {
      if (!generatedFile) return;
      try {
        await this.app.workspace.getLeaf(false).openFile(generatedFile);
      } catch (cause) {
        showError('unreadableReportOpenFailed', cause);
      }
    };
    createReport = async (): Promise<void> => {
      if (generating) return;
      clearMessages();
      setReportBusy(true);
      try {
        const result = await createUnreadableReportFile(this.app.vault, documents);
        if (!root.isConnected) {
          new Notice(t('unreadableReportCreated', { path: result.path }), 4000);
          return;
        }
        generatedFile = result.file;
        statusText.setText(t('unreadableReportCreated', { path: result.path }));
        openButton.hidden = false;
        openButton.focus();
      } catch (cause) {
        if (!root.isConnected) {
          new Notice(t('unreadableReportFailed', { message: errorMessage(cause) }), 5000);
          return;
        }
        showError('unreadableReportFailed', cause);
        reportButton.focus();
      } finally {
        if (root.isConnected) setReportBusy(false);
      }
    };
  }

  onClose(): void {
    this.contentEl.empty();
    const returnFocus = this.options.returnFocus;
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    this.options.onClose?.();
  }
}

export function openUnreadableFilesModal(
  app: App,
  options: UnreadableFilesModalOptions,
): UnreadableFilesModal {
  const modal = new UnreadableFilesModal(app, options);
  modal.open();
  return modal;
}
