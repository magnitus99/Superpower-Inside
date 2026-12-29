import { Notice } from 'obsidian';
import { t } from '../i18n';
import { confirmWithModal } from '../utils/modal-prompts';
import type { PluginLike } from '../settings';
import {
  createPromptEntry,
  DEFAULT_OBSIDIAN_PROMPT_ID,
  setActivePromptEntry,
  type PromptLibraryEntry,
} from './prompt-library';
import {
  createButton,
  createIconButton,
  createListRow,
  createRow,
  createSection,
} from '../utils/ui-primitives';
import { formatUserFacingError } from '../utils/user-facing-error';
import {
  focusPromptModalTarget,
  getSharedPromptModalAction,
  getPromptModalTabTarget,
  resolvePromptModalSelection,
  type PromptModalFocusTarget,
} from './prompt-library-modal-state';

let promptModalSequence = 0;

interface OpenPromptLibraryModalOptions {
  containerEl: HTMLElement;
  plugin: PluginLike;
  currentSessionPrompt: string | null;
  selectedModel: string;
  onApplyToSession?: (prompt: string) => void;
  onClose?: () => void;
}

export function openPromptLibraryModal(options: OpenPromptLibraryModalOptions): void {
  const doc = options.containerEl.ownerDocument;
  const activeHTMLElement = doc.defaultView?.HTMLElement;
  const previousFocus =
    activeHTMLElement && doc.activeElement instanceof activeHTMLElement ? doc.activeElement : null;
  const modalId = `superpower-inside-prompt-modal-${++promptModalSequence}`;
  const feedbackId = `${modalId}-prompt-feedback`;
  const protectedReasonId = `${modalId}-protected-reason`;
  const draftReasonId = `${modalId}-draft-reason`;
  const overlay = options.containerEl.createDiv({ cls: 'superpower-inside-prompt-overlay' });
  const modal = overlay.createDiv({ cls: 'superpower-inside-prompt-modal' });
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', `${modalId}-title`);
  modal.tabIndex = -1;
  const titleBar = modal.createDiv({ cls: 'superpower-inside-prompt-titlebar' });
  titleBar.createDiv({
    cls: 'superpower-inside-prompt-heading',
    text: t('promptLibraryTitle'),
    attr: { id: `${modalId}-title`, role: 'heading', 'aria-level': '2' },
  });
  const closeBtn = createIconButton(titleBar, {
    icon: 'x',
    ariaLabel: t('closeLabel'),
    title: t('closeLabel'),
    variant: 'ghost',
    className: 'superpower-inside-prompt-close',
  });
  closeBtn.setAttribute('data-prompt-focus', 'closeButton');

  const form = modal.createEl('form', {
    cls: 'superpower-inside-prompt-form',
    attr: { novalidate: 'true' },
  });
  const body = form.createDiv({ cls: 'superpower-inside-prompt-body' });
  const listPane = body.createDiv({ cls: 'superpower-inside-prompt-list-pane' });
  const detailPane = body.createDiv({ cls: 'superpower-inside-prompt-detail-pane' });
  const footer = form.createDiv({ cls: 'superpower-inside-prompt-footer' });

  let selectedId =
    options.plugin.settings.chat.activePromptId ??
    options.plugin.settings.chat.promptLibrary[0]?.id ??
    DEFAULT_OBSIDIAN_PROMPT_ID;
  let isClosed = false;
  const mutationAction = getSharedPromptModalAction(options.plugin);
  let mutationFocusTarget: PromptModalFocusTarget = 'selectedPrompt';
  let localMutationInProgress = false;
  let unsubscribeMutation = (): void => undefined;
  let draft: { id: string; title: string; description: string; content: string } | null = null;
  let confirmingDiscard = false;
  let feedbackEl: HTMLElement | null = null;
  let submitForm = (): void => undefined;
  const confirmDiscardDraft = async (): Promise<boolean> => {
    if (!draft) return true;
    if (confirmingDiscard) return false;
    confirmingDiscard = true;
    try {
      if (!(await confirmWithModal(options.plugin.app, t('settingsDiscardPromptDraft'))))
        return false;
      draft = null;
      return true;
    } finally {
      confirmingDiscard = false;
    }
  };

  const close = (): void => {
    if (isClosed) return;
    if (localMutationInProgress) {
      new Notice(t('promptMutationInProgress'));
      return;
    }
    isClosed = true;
    unsubscribeMutation();
    overlay.remove();
    if (previousFocus?.isConnected) previousFocus.focus();
    options.onClose?.();
  };
  const requestClose = (): void => {
    void confirmDiscardDraft().then((discard) => {
      if (discard) close();
    });
  };
  closeBtn.addEventListener('click', requestClose);
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) requestClose();
  });
  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      requestClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      modal.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((control) => control.getClientRects().length > 0);
    if (focusable.length === 0) {
      event.preventDefault();
      modal.focus();
      return;
    }
    const nextTarget = getPromptModalTabTarget(focusable, doc.activeElement, event.shiftKey);
    if (nextTarget) {
      event.preventDefault();
      nextTarget.focus();
    }
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submitForm();
  });

  const saveSettings = async (): Promise<boolean> => {
    try {
      const result = await options.plugin.saveSettings({ reinitSearch: false, reinitMcp: false });
      if (!result.success && result.mcpErrors && result.mcpErrors.length > 0) {
        new Notice(t('settingsSaveMcpReconnectFailed', { count: result.mcpErrors.length }), 5000);
      }
      return result.success;
    } catch (error) {
      const message = formatUserFacingError(error);
      new Notice(t('promptSettingsSaveFailed', { message }), 5000);
      return false;
    }
  };

  const getSelectedEntry = (): PromptLibraryEntry | null =>
    options.plugin.settings.chat.promptLibrary.find((entry) => entry.id === selectedId) ?? null;

  const selectEntry = (id: string): void => {
    if (mutationAction.isRunning) return;
    if (id === selectedId) return;
    void confirmDiscardDraft().then((discard) => {
      if (!discard || isClosed) return;
      selectedId = id;
      render('selectedPrompt');
    });
  };

  const setMutationBusy = (): void => {
    modal.setAttribute('aria-busy', 'true');
    const controls = Array.from(
      form.querySelectorAll<HTMLElement>('button, input, select, textarea'),
    );
    for (const control of controls) {
      control.setAttribute('disabled', '');
    }
    closeBtn.focus();
  };

  const runMutation = async (
    focusTarget: PromptModalFocusTarget,
    action: () => Promise<void>,
  ): Promise<void> => {
    mutationFocusTarget = focusTarget;
    await mutationAction.tryRun(async () => {
      localMutationInProgress = true;
      try {
        await action();
      } finally {
        localMutationInProgress = false;
      }
    });
  };

  const createNewPrompt = async (): Promise<void> => {
    if (!(await confirmDiscardDraft()) || isClosed) return;
    await runMutation('titleInput', async () => {
      const previousLibrary = options.plugin.settings.chat.promptLibrary;
      const previousSelectedId = selectedId;
      const entry = createPromptEntry({
        title: t('promptNewSystemPromptTitle'),
        description: t('manualPromptDescription'),
        content: options.currentSessionPrompt?.trim() || '',
        source: 'user',
      });
      options.plugin.settings.chat.promptLibrary = [
        entry,
        ...options.plugin.settings.chat.promptLibrary,
      ];
      selectedId = entry.id;
      if (!(await saveSettings())) {
        options.plugin.settings.chat.promptLibrary = previousLibrary;
        selectedId = previousSelectedId;
      }
    });
  };

  const deleteSelectedPrompt = async (): Promise<void> => {
    await runMutation('selectedPrompt', async () => {
      const entry = getSelectedEntry();
      if (!entry || entry.id === DEFAULT_OBSIDIAN_PROMPT_ID) return;
      const confirmed = await confirmWithModal(
        options.plugin.app,
        t('promptDeleteConfirm', { title: entry.title }),
        { confirmText: t('deleteLabel') },
      );
      if (!confirmed) return;
      const previousLibrary = options.plugin.settings.chat.promptLibrary;
      const previousActivePromptId = options.plugin.settings.chat.activePromptId;
      const previousSystemPrompt = options.plugin.settings.chat.systemPrompt;
      const previousSelectedId = selectedId;
      options.plugin.settings.chat.promptLibrary =
        options.plugin.settings.chat.promptLibrary.filter((item) => item.id !== entry.id);
      if (options.plugin.settings.chat.activePromptId === entry.id) {
        const defaultEntry = options.plugin.settings.chat.promptLibrary.find(
          (item) => item.id === DEFAULT_OBSIDIAN_PROMPT_ID,
        );
        if (defaultEntry) setActivePromptEntry(options.plugin.settings, defaultEntry);
      }
      selectedId =
        options.plugin.settings.chat.activePromptId ??
        options.plugin.settings.chat.promptLibrary[0]?.id ??
        DEFAULT_OBSIDIAN_PROMPT_ID;
      if (!(await saveSettings())) {
        options.plugin.settings.chat.promptLibrary = previousLibrary;
        options.plugin.settings.chat.activePromptId = previousActivePromptId;
        options.plugin.settings.chat.systemPrompt = previousSystemPrompt;
        selectedId = previousSelectedId;
      } else {
        draft = null;
      }
    });
  };

  const saveSelectedPrompt = async (
    titleInput: HTMLInputElement,
    descriptionInput: HTMLInputElement,
    contentInput: HTMLTextAreaElement,
  ): Promise<void> => {
    feedbackEl?.setText('');
    contentInput.removeAttribute('aria-invalid');
    const content = contentInput.value.trim();
    if (!content) {
      feedbackEl?.setText(t('promptBodyRequired'));
      contentInput.setAttribute('aria-invalid', 'true');
      contentInput.focus();
      return;
    }
    const title = titleInput.value.trim() || t('systemPrompt');
    const description = descriptionInput.value.trim() || undefined;
    await runMutation('titleInput', async () => {
      const entry = getSelectedEntry();
      if (!entry) return;
      const entryIndex = options.plugin.settings.chat.promptLibrary.indexOf(entry);
      if (entryIndex < 0) return;
      const previousEntry = { ...entry };
      const previousSystemPrompt = options.plugin.settings.chat.systemPrompt;
      entry.title = title;
      entry.description = description;
      entry.content = content;
      entry.source = entry.source === 'default' ? 'user' : entry.source;
      entry.updatedAt = new Date().toISOString();
      if (options.plugin.settings.chat.activePromptId === entry.id) {
        setActivePromptEntry(options.plugin.settings, entry);
      }
      if (!(await saveSettings())) {
        options.plugin.settings.chat.promptLibrary[entryIndex] = previousEntry;
        options.plugin.settings.chat.systemPrompt = previousSystemPrompt;
        return;
      }
      draft = null;
      new Notice(t('promptSavedNotice'));
    });
  };

  const applySelectedToSession = (): void => {
    if (draft) {
      new Notice(t('settingsPromptDraftHelp'));
      return;
    }
    const entry = getSelectedEntry();
    if (!entry || !options.onApplyToSession) return;
    options.onApplyToSession(entry.content);
    new Notice(t('promptAppliedToSessionNotice', { title: entry.title }));
  };

  const setSelectedAsGlobalDefault = async (): Promise<void> => {
    if (draft) {
      new Notice(t('settingsPromptDraftHelp'));
      return;
    }
    await runMutation('titleInput', async () => {
      const entry = getSelectedEntry();
      if (!entry) return;
      const previousActivePromptId = options.plugin.settings.chat.activePromptId;
      const previousSystemPrompt = options.plugin.settings.chat.systemPrompt;
      setActivePromptEntry(options.plugin.settings, entry);
      if (!(await saveSettings())) {
        options.plugin.settings.chat.activePromptId = previousActivePromptId;
        options.plugin.settings.chat.systemPrompt = previousSystemPrompt;
        return;
      }
      new Notice(t('promptSetGlobalDefaultNotice', { title: entry.title }));
    });
  };

  const renderList = (): void => {
    listPane.empty();
    const section = createSection(listPane, {
      icon: 'list',
      title: t('promptListSectionTitle'),
    });
    const actionHost = section.header.createDiv({ cls: 'superpower-inside-section-action' });
    const newBtn = createIconButton(actionHost, {
      icon: 'plus',
      ariaLabel: t('newPromptButton'),
      title: t('newPromptButton'),
      onClick: () => void createNewPrompt(),
    });
    newBtn.setAttribute('data-prompt-focus', 'newPromptButton');
    const list = section.body.createDiv({ cls: 'superpower-inside-prompt-list' });
    for (const entry of options.plugin.settings.chat.promptLibrary) {
      const isActive = entry.id === selectedId;
      const isGlobalDefault = entry.id === options.plugin.settings.chat.activePromptId;
      const row = createListRow(list, {
        icon: 'message-square',
        title: entry.title,
        subtitle: formatPromptSource(entry),
        badge: isGlobalDefault ? t('globalDefault') : undefined,
        onClick: () => selectEntry(entry.id),
      });
      row.root.toggleClass('is-active', isActive);
      if (isActive) {
        row.main.setAttribute('aria-current', 'true');
        row.main.setAttribute('data-prompt-focus', 'selectedPrompt');
      }
    }
  };

  const renderDetail = (): void => {
    detailPane.empty();
    footer.empty();
    feedbackEl = null;
    submitForm = (): void => undefined;
    const entry = getSelectedEntry();
    if (!entry) {
      detailPane.createDiv({ cls: 'superpower-inside-prompt-empty', text: t('promptEmptyState') });
      return;
    }

    const section = createSection(detailPane, {
      icon: 'message-square',
      title: t('promptEditorSectionTitle'),
    });
    const titleId = `${modalId}-prompt-title`;
    const titleRow = createRow(section.body);
    titleRow.main.createEl('label', {
      cls: 'superpower-inside-row-label',
      text: t('titleLabel'),
      attr: { for: titleId },
    });
    const titleInput = titleRow.control.createEl('input', {
      cls: 'superpower-inside-prompt-input',
      attr: {
        id: titleId,
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
      },
    });
    titleInput.setAttribute('data-prompt-focus', 'titleInput');
    titleInput.value = entry.title;

    const descriptionId = `${modalId}-prompt-description`;
    const descriptionRow = createRow(section.body);
    descriptionRow.main.createEl('label', {
      cls: 'superpower-inside-row-label',
      text: t('descriptionLabel'),
      attr: { for: descriptionId },
    });
    const descriptionInput = descriptionRow.control.createEl('input', {
      cls: 'superpower-inside-prompt-input',
      attr: {
        id: descriptionId,
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
      },
    });
    descriptionInput.value = entry.description ?? '';

    const contentId = `${modalId}-prompt-content`;
    const contentRow = createRow(section.body);
    contentRow.main.createEl('label', {
      cls: 'superpower-inside-row-label',
      text: t('systemPrompt'),
      attr: { for: contentId },
    });
    const contentInput = contentRow.control.createEl('textarea', {
      cls: 'superpower-inside-prompt-textarea',
      attr: {
        id: contentId,
        rows: '12',
        spellcheck: 'false',
        placeholder: t('systemPromptPlaceholder'),
        'aria-describedby': feedbackId,
      },
    });
    contentInput.spellcheck = false;
    contentInput.value = entry.content;
    if (draft?.id === entry.id) {
      titleInput.value = draft.title;
      descriptionInput.value = draft.description;
      contentInput.value = draft.content;
    }
    const feedback = section.body.createDiv({
      cls: 'superpower-inside-prompt-feedback',
      attr: { id: feedbackId, role: 'alert', 'aria-live': 'assertive', 'aria-atomic': 'true' },
    });
    feedbackEl = feedback;

    const actions = footer.createDiv({
      cls: 'superpower-inside-modal-actions superpower-inside-prompt-actions',
    });
    const deleteBtn = createButton(actions, {
      label: t('deleteLabel'),
      variant: 'ghost',
      className: 'superpower-inside-prompt-delete',
      onClick: () => void deleteSelectedPrompt(),
    });
    deleteBtn.disabled = entry.id === DEFAULT_OBSIDIAN_PROMPT_ID;
    if (deleteBtn.disabled) {
      footer.createDiv({
        cls: 'superpower-inside-prompt-action-help',
        text: t('promptProtectedReason'),
        attr: { id: protectedReasonId },
      });
      deleteBtn.setAttribute('aria-describedby', protectedReasonId);
    }
    let applyBtn: HTMLButtonElement | null = null;
    if (options.onApplyToSession) {
      applyBtn = createButton(actions, {
        label: t('applyToCurrentSession'),
        variant: 'secondary',
        onClick: applySelectedToSession,
      });
    }
    const defaultBtn = createButton(actions, {
      label:
        entry.id === options.plugin.settings.chat.activePromptId
          ? t('globalDefault')
          : t('setGlobalDefault'),
      variant: 'secondary',
      onClick: () => void setSelectedAsGlobalDefault(),
    });
    createButton(actions, {
      label: t('save'),
      variant: 'primary',
      type: 'submit',
      onClick: (event) => {
        event.preventDefault();
        submitForm();
      },
    });
    const draftReason = footer.createDiv({
      cls: 'superpower-inside-prompt-action-help',
      text: t('promptSaveBeforeApply'),
      attr: { id: draftReasonId, role: 'status' },
    });
    const updateActionAvailability = (): void => {
      draftReason.hidden = !draft;
      if (applyBtn) {
        applyBtn.disabled = Boolean(draft);
        applyBtn.setAttribute('aria-describedby', draftReasonId);
      }
      defaultBtn.disabled =
        Boolean(draft) || entry.id === options.plugin.settings.chat.activePromptId;
      defaultBtn.setAttribute('aria-describedby', draftReasonId);
    };
    const keepDraft = (): void => {
      draft = {
        id: entry.id,
        title: titleInput.value,
        description: descriptionInput.value,
        content: contentInput.value,
      };
      updateActionAvailability();
    };
    const clearContentError = (): void => {
      feedbackEl?.setText('');
      contentInput.removeAttribute('aria-invalid');
    };
    titleInput.addEventListener('input', keepDraft);
    descriptionInput.addEventListener('input', keepDraft);
    contentInput.addEventListener('input', () => {
      clearContentError();
      keepDraft();
    });
    updateActionAvailability();
    submitForm = (): void => {
      void saveSelectedPrompt(titleInput, descriptionInput, contentInput);
    };
  };

  function render(focusTarget?: PromptModalFocusTarget): void {
    selectedId = resolvePromptModalSelection(
      selectedId,
      options.plugin.settings.chat.activePromptId,
      options.plugin.settings.chat.promptLibrary.map((entry) => entry.id),
      DEFAULT_OBSIDIAN_PROMPT_ID,
    );
    renderList();
    renderDetail();
    if (focusTarget && !focusPromptModalTarget(modal, focusTarget)) {
      modal.focus();
    }
  }

  render();
  let hasObservedMutationState = false;
  unsubscribeMutation = mutationAction.subscribe((running) => {
    if (isClosed) return;
    if (running) {
      setMutationBusy();
    } else if (hasObservedMutationState) {
      modal.removeAttribute('aria-busy');
      render(mutationFocusTarget);
    }
    hasObservedMutationState = true;
  });
  closeBtn.focus();
}

function formatPromptSource(entry: PromptLibraryEntry): string {
  const source =
    entry.source === 'default'
      ? t('promptSourceDefault')
      : entry.source === 'generated'
        ? t('promptSourceGenerated')
        : t('promptSourceUser');
  const model = entry.model ? ` · ${entry.model}` : '';
  return `${source}${model}`;
}
