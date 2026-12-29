import type { App, Vault } from 'obsidian';
import { formatNumber, t } from '../i18n';
import { isDomInstance } from '../utils/dom';
import type { RefreshBus } from '../utils/refresh-bus';
import { runActionWithFeedback } from '../utils/action-feedback';
import { formatUserFacingError } from '../utils/user-facing-error';
import { createButton, createIconButton, createListRow } from '../utils/ui-primitives';
import { setIconButtonLabel } from '../utils/icon-button';
import { deleteChat, listChatMetasAsync, renameChat } from './persistence';
import type { ChatSessionMeta } from './types';
import { getPromptModalTabTarget } from './prompt-library-modal-state';

const HIDDEN_CLASS = 'superpower-inside-hidden';
let sessionModalSequence = 0;

/** 날짜를 기준으로 세션을 그룹핑하기 위한 키 */
type DateGroup = 'today' | 'yesterday' | 'thisWeek' | 'thisMonth' | 'older';

function getDateGroup(dateStr: string): DateGroup {
  const date = new Date(dateStr);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today.getTime() - 86400000);
  const weekStart = new Date(today.getTime() - today.getDay() * 86400000);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  if (date >= today) return 'today';
  if (date >= yesterday) return 'yesterday';
  if (date >= weekStart) return 'thisWeek';
  if (date >= monthStart) return 'thisMonth';
  return 'older';
}

function getGroupLabel(group: DateGroup): string {
  switch (group) {
    case 'today':
      return t('chatGroupToday');
    case 'yesterday':
      return t('chatGroupYesterday');
    case 'thisWeek':
      return t('chatGroupThisWeek');
    case 'thisMonth':
      return t('chatGroupThisMonth');
    case 'older':
      return t('chatGroupOlder');
  }
}

export function openSessionHistoryModal(
  containerEl: HTMLElement,
  app: App,
  vault: Vault,
  saveFolder: string,
  onLoadSession: (filePath: string) => void,
  currentSessionPath?: string | null,
  sessionsEventBus?: Pick<RefreshBus, 'emit' | 'on'>,
): void {
  const activeVault = app.vault;
  void vault;
  const doc = containerEl.ownerDocument;
  const previousFocus = doc.activeElement;
  const modalId = `superpower-inside-session-modal-${++sessionModalSequence}`;
  const overlay = containerEl.createDiv({ cls: 'superpower-inside-session-overlay' });
  const modal = overlay.createDiv({
    cls: 'superpower-inside-session-modal',
    attr: {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': `${modalId}-title`,
      tabindex: '-1',
    },
  });

  // 제목 표시줄
  const titleBar = modal.createDiv({ cls: 'superpower-inside-session-modal-title' });
  titleBar.createDiv({
    cls: 'superpower-inside-session-modal-heading',
    text: t('chatHistory'),
    attr: { id: `${modalId}-title`, role: 'heading', 'aria-level': '2' },
  });

  const titleActions = titleBar.createDiv({ cls: 'superpower-inside-session-title-actions' });
  const closeBtn = createIconButton(titleActions, {
    icon: 'x',
    ariaLabel: t('closeLabel'),
    title: t('closeLabel'),
    variant: 'ghost',
    className: 'superpower-inside-session-close-btn',
  });

  // 검색 입력
  const searchContainer = modal.createDiv({ cls: 'superpower-inside-session-search-container' });
  const searchInput = searchContainer.createEl('input', {
    cls: 'superpower-inside-session-search-input',
    attr: {
      type: 'text',
      placeholder: t('chatSearchPlaceholder'),
      'aria-label': t('chatSearchPlaceholder'),
    },
  });
  const searchClear = createIconButton(searchContainer, {
    icon: 'x',
    ariaLabel: t('chatSearchClear'),
    title: t('chatSearchClear'),
    variant: 'ghost',
    className: 'superpower-inside-session-search-clear',
  });
  searchClear.addClass(HIDDEN_CLASS);

  // 목록
  const listEl = modal.createDiv({ cls: 'superpower-inside-session-modal-list' });
  const footerEl = modal.createDiv({ cls: 'superpower-inside-session-footer' });
  const countEl = footerEl.createSpan({ cls: 'superpower-inside-session-count' });

  let deleteConfirmPath: string | null = null;
  let allMetas: ChatSessionMeta[] = [];
  let searchQuery = '';
  let isClosed = false;
  let unsubscribeSessions = (): void => undefined;
  let focusPath: string | null = null;

  const close = (): void => {
    if (isClosed) return;
    isClosed = true;
    unsubscribeSessions();
    overlay.remove();
    if (previousFocus?.isConnected && isDomInstance(previousFocus, HTMLElement))
      previousFocus.focus();
  };

  const renderLoading = (): void => {
    listEl.empty();
    listEl.createDiv({ cls: 'superpower-inside-session-empty', text: t('chatHistoryLoading') });
    countEl.setText('');
  };

  const renderEmpty = (isSearch: boolean): void => {
    listEl.empty();
    listEl.createDiv({
      cls: 'superpower-inside-session-empty',
      text: isSearch ? t('chatNoSearchResults') : t('chatNoSavedSessions'),
    });
    countEl.setText('');
  };

  const renderError = (): void => {
    listEl.empty();
    const empty = listEl.createDiv({ cls: 'superpower-inside-session-empty' });
    empty.createDiv({ text: t('error') });
    createButton(empty, {
      label: t('retryLabel'),
      variant: 'secondary',
      onClick: () => void loadMetas(),
    });
    countEl.setText('');
  };

  const formatRelativeTime = (dateStr: string): string => {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMin = Math.floor(diffMs / 60000);
    const diffHour = Math.floor(diffMs / 3600000);
    const diffDay = Math.floor(diffMs / 86400000);

    if (diffMin < 1) return t('timestampJustNow');
    if (diffMin < 60) return t('timestampMinutesAgo', { count: diffMin });
    if (diffHour < 24) return t('timestampHoursAgo', { count: diffHour });
    if (diffDay < 7) return t('timestampDaysAgo', { count: diffDay });
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date);
  };

  const renderMetas = (metas: ChatSessionMeta[]): void => {
    const activeRow = doc.activeElement?.closest<HTMLElement>('.superpower-inside-session-item');
    if (activeRow && listEl.contains(activeRow))
      focusPath ??= activeRow.dataset.sessionPath ?? null;
    listEl.empty();
    deleteConfirmPath = null;

    if (metas.length === 0) {
      renderEmpty(searchQuery.length > 0);
      if (focusPath) searchInput.focus();
      focusPath = null;
      return;
    }

    countEl.setText(t('chatSessionCount', { count: metas.length }));

    // 날짜별 그룹핑
    const groups = new Map<DateGroup, ChatSessionMeta[]>();
    const groupOrder: DateGroup[] = ['today', 'yesterday', 'thisWeek', 'thisMonth', 'older'];

    for (const meta of metas) {
      const effectiveDate = meta.updated ?? meta.created;
      const group = getDateGroup(effectiveDate);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(meta);
    }

    for (const groupKey of groupOrder) {
      const groupMetas = groups.get(groupKey);
      if (!groupMetas || groupMetas.length === 0) continue;

      const groupHeader = listEl.createDiv({ cls: 'superpower-inside-session-group-header' });
      groupHeader.createSpan({
        cls: 'superpower-inside-session-group-label',
        text: getGroupLabel(groupKey),
      });
      groupHeader.createSpan({
        cls: 'superpower-inside-session-group-count',
        text: formatNumber(groupMetas.length),
      });

      for (const meta of groupMetas) {
        const isCurrentSession = meta.filePath === currentSessionPath;
        const metaParts: string[] = [];
        if (meta.provider) metaParts.push(meta.provider);
        if (meta.model) metaParts.push(meta.model);
        metaParts.push(`${formatNumber(meta.messageCount)}${t('chatMessageUnit')}`);
        metaParts.push(formatRelativeTime(meta.updated ?? meta.created));
        const subtitleParts = [metaParts.join(' · ')];
        if (meta.preview) subtitleParts.push(meta.preview);
        const row = createListRow(listEl, {
          title: meta.title,
          badge: isCurrentSession ? t('chatCurrentSession') : undefined,
          subtitle: subtitleParts.join('\n'),
          onClick: () => {
            close();
            onLoadSession(meta.filePath);
          },
        });
        row.root.addClass('superpower-inside-session-item');
        if (isCurrentSession) row.root.addClass('is-active');
        row.root.dataset.sessionPath = meta.filePath;
        row.main.addClass('superpower-inside-session-open');
        if (isCurrentSession) row.main.setAttribute('aria-current', 'true');
        if (row.badgeEl) row.badgeEl.addClass('superpower-inside-session-current-badge');

        const actionsEl = row.root.createDiv({ cls: 'superpower-inside-session-item-actions' });
        const renameBtn = createIconButton(actionsEl, {
          icon: 'pencil',
          ariaLabel: t('chatRenameSession'),
          title: t('chatRenameSession'),
          variant: 'ghost',
        });
        const deleteBtn = createIconButton(actionsEl, {
          icon: 'trash-2',
          ariaLabel: t('chatDeleteSession'),
          title: t('chatDeleteSession'),
          variant: 'ghost',
        });

        renameBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          deleteConfirmPath = null;
          startRename(meta, row.root);
        });
        deleteBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          if (deleteConfirmPath !== meta.filePath) {
            deleteConfirmPath = meta.filePath;
            deleteBtn.addClass('is-confirming');
            deleteBtn.setAttribute('aria-label', t('chatDeleteConfirm'));
            deleteBtn.setAttribute('title', t('chatDeleteConfirm'));
            setIconButtonLabel(deleteBtn, t('chatDeleteConfirm'));
            return;
          }

          void runActionWithFeedback({
            button: deleteBtn,
            loadingText: t('mcpRefreshing'),
            refreshBus: sessionsEventBus,
            refreshDomains: ['sessions'],
            action: async () => {
              try {
                await deleteChat(app.fileManager, activeVault, meta.filePath);
                focusPath = meta.filePath;
                await loadMetas();
                return { status: 'success', detail: t('chatSessionDeletedNotice') };
              } catch (err) {
                deleteConfirmPath = null;
                const message = formatUserFacingError(err);
                return {
                  status: 'error',
                  detail: message,
                  notice: t('chatSessionDeleteFailedNotice', { message }),
                };
              }
            },
          });
        });
        if (focusPath === meta.filePath) row.main.focus();
      }
    }
    if (focusPath && !metas.some((meta) => meta.filePath === focusPath)) searchInput.focus();
    focusPath = null;
  };

  const startRename = (meta: ChatSessionMeta, itemEl: HTMLElement): void => {
    itemEl.querySelector<HTMLElement>('.superpower-inside-session-open')?.remove();
    const infoEl = itemEl.createDiv({ cls: 'superpower-inside-session-item-info' });

    const inputEl = infoEl.createEl('input', {
      cls: 'superpower-inside-session-title-input',
      value: meta.title,
      attr: { 'aria-label': t('chatSessionTitle') },
    });
    const editActions = infoEl.createDiv({ cls: 'superpower-inside-session-inline-actions' });
    const saveBtn = createButton(editActions, {
      label: t('save'),
      variant: 'primary',
    });
    createButton(editActions, {
      label: t('cancel'),
      variant: 'secondary',
      onClick: () => {
        focusPath = meta.filePath;
        void loadMetas();
      },
    });

    const save = async (): Promise<void> => {
      await runActionWithFeedback({
        button: saveBtn,
        loadingText: t('mcpRefreshing'),
        refreshBus: sessionsEventBus,
        refreshDomains: ['sessions'],
        action: async () => {
          const nextTitle = inputEl.value.trim();
          if (!nextTitle) {
            const freshMetas = await listChatMetasAsync(activeVault, saveFolder);
            if (!isClosed) {
              focusPath = meta.filePath;
              renderMetas(freshMetas);
            }
            return { status: 'noop', detail: t('chatSessionRenameEmptyNotice') };
          }
          if (nextTitle === meta.title) {
            const freshMetas = await listChatMetasAsync(activeVault, saveFolder);
            if (!isClosed) {
              focusPath = meta.filePath;
              renderMetas(freshMetas);
            }
            return { status: 'noop', detail: t('chatSessionRenameNoChangeNotice') };
          }
          try {
            await renameChat(activeVault, meta.filePath, nextTitle);
            focusPath = meta.filePath;
            await loadMetas();
            return { status: 'success', detail: t('chatSessionRenamedNotice') };
          } catch (err) {
            const message = formatUserFacingError(err);
            return {
              status: 'error',
              detail: message,
              notice: t('chatSessionRenameFailedNotice', { message }),
            };
          }
        },
      });
    };

    saveBtn.addEventListener('click', () => void save());
    inputEl.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') void save();
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        focusPath = meta.filePath;
        void loadMetas();
      }
    });
    inputEl.focus();
    inputEl.select();
  };

  const filterAndRender = (): void => {
    const query = searchQuery.toLowerCase().trim();
    if (!query) {
      renderMetas(allMetas);
      return;
    }
    const filtered = allMetas.filter(
      (m) =>
        m.title.toLowerCase().includes(query) ||
        (m.preview && m.preview.toLowerCase().includes(query)) ||
        (m.provider && m.provider.toLowerCase().includes(query)) ||
        (m.model && m.model.toLowerCase().includes(query)),
    );
    renderMetas(filtered);
  };

  const loadMetas = async (): Promise<void> => {
    deleteConfirmPath = null;
    renderLoading();
    try {
      allMetas = await listChatMetasAsync(activeVault, saveFolder);
      if (isClosed) return;
      filterAndRender();
    } catch {
      if (!isClosed) renderError();
    }
  };

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    searchClear.toggleClass(HIDDEN_CLASS, !searchQuery);
    filterAndRender();
  });

  searchClear.addEventListener('click', () => {
    searchInput.value = '';
    searchQuery = '';
    searchClear.addClass(HIDDEN_CLASS);
    searchInput.focus();
    filterAndRender();
  });

  closeBtn.addEventListener('click', close);
  // 초기 로드
  void loadMetas();

  // sessions 이벤트 수신 시 자동 갱신
  if (sessionsEventBus?.on) {
    unsubscribeSessions = sessionsEventBus.on('sessions', () => {
      if (!isClosed) void loadMetas();
    });
  }

  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) close();
  });

  overlay.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(
      modal.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])'),
    ).filter((control) => control.getClientRects().length > 0);
    const next = getPromptModalTabTarget(focusable, doc.activeElement, event.shiftKey);
    if (next) {
      event.preventDefault();
      next.focus();
    }
  });
  searchInput.focus();
}
