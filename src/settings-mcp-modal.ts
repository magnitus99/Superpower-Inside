import { App, Modal, SecretComponent } from 'obsidian';
import { t } from './i18n';
import type { MCPServerConfig } from './settings';
import { validateMcpJson } from './utils/mcp-json';
import { createButton, createRow, createSection } from './utils/ui-primitives';
import { formatUserFacingDetail } from './utils/user-facing-error';

type ServerTransport = 'stdio' | 'http' | 'sse';

interface FieldRow {
  row: ReturnType<typeof createRow>;
  control: HTMLElement;
  describedBy: string;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === 'string')
  );
}

function parseJsonField(text: string): { ok: true; value: unknown } | { ok: false; message: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, message: formatUserFacingDetail(detail) };
  }
}

/** 서버 프로세스에 적용하지 않고 부모 편집기의 초안만 수정합니다. */
export class McpServerDraftModal extends Modal {
  constructor(
    app: App,
    private readonly server: MCPServerConfig | null,
    private readonly onDraft: (server: MCPServerConfig) => boolean,
  ) {
    super(app);
  }

  onOpen(): void {
    this.setTitle(t(this.server ? 'settingsEditServer' : 'settingsAddServer'));
    let name = this.server?.name ?? '';
    let command = this.server?.command ?? '';
    let url = this.server?.url ?? '';
    let transport: ServerTransport = this.server?.transport ?? (url ? 'http' : 'stdio');
    let authTokenSecret = this.server?.authTokenSecret ?? '';
    let args = JSON.stringify(this.server?.args ?? [], null, 2);
    let env = JSON.stringify(this.server?.env ?? {}, null, 2);

    const body = this.contentEl;
    body.classList.add('superpower-inside-mcp-draft');
    const form = body.createEl('form', {
      cls: 'superpower-inside-mcp-form',
      attr: { novalidate: 'true' },
    });
    const section = createSection(form, {
      icon: 'list',
      title: t('mcpServersSectionTitle'),
    });
    const feedbackId = 'superpower-inside-mcp-draft-feedback';
    const fieldRow = (
      id: string,
      labelText: string,
      options: { description?: string; descriptionId?: string } = {},
    ): FieldRow => {
      const row = createRow(section.body);
      row.main.createEl('label', {
        cls: 'superpower-inside-row-label',
        text: labelText,
        attr: { for: id },
      });
      const describedBy = [feedbackId];
      if (options.description) {
        row.main.createSpan({
          cls: 'superpower-inside-row-description',
          text: options.description,
          ...(options.descriptionId ? { attr: { id: options.descriptionId } } : {}),
        });
        if (options.descriptionId) describedBy.unshift(options.descriptionId);
      }
      return { row, control: row.control, describedBy: describedBy.join(' ') };
    };

    const nameField = fieldRow('superpower-inside-mcp-name', t('settingsServerName'));
    const nameInput = nameField.control.createEl('input', {
      attr: {
        id: 'superpower-inside-mcp-name',
        name: 'name',
        type: 'text',
        required: 'true',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-describedby': nameField.describedBy,
      },
    });
    nameInput.required = true;
    nameInput.spellcheck = false;
    nameInput.value = name;

    const transportField = fieldRow(
      'superpower-inside-mcp-transport',
      t('settingsServerTransport'),
    );
    const transportSelect = transportField.control.createEl('select', {
      attr: {
        id: 'superpower-inside-mcp-transport',
        name: 'transport',
        'aria-describedby': transportField.describedBy,
      },
    });
    for (const option of [
      { value: 'stdio', label: 'stdio' },
      { value: 'http', label: 'Streamable HTTP' },
      { value: 'sse', label: 'SSE' },
    ]) {
      const optionEl = transportSelect.createEl('option', { text: option.label });
      optionEl.value = option.value;
    }
    transportSelect.value = transport;

    const urlField = fieldRow('superpower-inside-mcp-url', t('settingsServerUrl'));
    const urlInput = urlField.control.createEl('input', {
      attr: {
        id: 'superpower-inside-mcp-url',
        name: 'url',
        type: 'url',
        inputmode: 'url',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-describedby': urlField.describedBy,
      },
    });
    urlInput.spellcheck = false;
    urlInput.value = url;

    const authField = fieldRow('superpower-inside-mcp-auth', t('settingsServerAuthSecret'), {
      description: t('settingsServerAuthSecretDetail'),
      descriptionId: 'superpower-inside-mcp-auth-help',
    });
    const authControl = authField.control.createDiv({
      cls: 'superpower-inside-mcp-secret',
      attr: {
        role: 'group',
        'aria-label': t('settingsServerAuthSecret'),
        'aria-describedby': authField.describedBy,
      },
    });
    new SecretComponent(this.app, authControl)
      .setValue(authTokenSecret)
      .onChange((value) => {
        authTokenSecret = value ?? '';
      });

    const commandField = fieldRow(
      'superpower-inside-mcp-command',
      t('settingsServerCommand'),
    );
    const commandInput = commandField.control.createEl('input', {
      attr: {
        id: 'superpower-inside-mcp-command',
        name: 'command',
        type: 'text',
        autocomplete: 'off',
        spellcheck: 'false',
        'aria-describedby': commandField.describedBy,
      },
    });
    commandInput.spellcheck = false;
    commandInput.value = command;

    const argsField = fieldRow('superpower-inside-mcp-args', t('settingsServerArgs'), {
      description: t('settingsServerArgsDetail'),
      descriptionId: 'superpower-inside-mcp-args-help',
    });
    const argsInput = argsField.control.createEl('textarea', {
      attr: {
        id: 'superpower-inside-mcp-args',
        name: 'args',
        rows: '3',
        spellcheck: 'false',
        'aria-describedby': argsField.describedBy,
      },
    });
    argsInput.spellcheck = false;
    argsInput.value = args;

    const envField = fieldRow('superpower-inside-mcp-env', t('settingsServerEnv'), {
      description: t('settingsServerEnvDetail'),
      descriptionId: 'superpower-inside-mcp-env-help',
    });
    const envInput = envField.control.createEl('textarea', {
      attr: {
        id: 'superpower-inside-mcp-env',
        name: 'env',
        rows: '3',
        spellcheck: 'false',
        'aria-describedby': envField.describedBy,
      },
    });
    envInput.spellcheck = false;
    envInput.value = env;

    const remoteRows = [urlField.row.root, authField.row.root];
    const localRows = [commandField.row.root, argsField.row.root, envField.row.root];
    const refreshTransport = (): void => {
      for (const row of localRows) {
        row.toggleClass('superpower-inside-hidden', transport !== 'stdio');
      }
      for (const row of remoteRows) {
        row.toggleClass('superpower-inside-hidden', transport === 'stdio');
      }
    };

    const feedback = section.body.createDiv({
      cls: 'superpower-inside-mcp-feedback',
      attr: {
        id: feedbackId,
        role: 'alert',
        'aria-live': 'assertive',
        'aria-atomic': 'true',
      },
    });
    const clearError = (): void => {
      feedback.setText('');
      for (const control of [
        nameInput,
        transportSelect,
        urlInput,
        commandInput,
        argsInput,
        envInput,
      ]) {
        control.removeAttribute('aria-invalid');
      }
      authControl.removeAttribute('aria-invalid');
    };
    const showError = (message: string, target?: HTMLElement): void => {
      feedback.setText(message);
      if (!target) return;
      target.setAttribute('aria-invalid', 'true');
      if (typeof target.focus === 'function') target.focus();
    };

    const submitServer = (): void => {
      clearError();
      const trimmedName = name.trim();
      if (!trimmedName) {
        showError(t('settingsServerNameRequired'), nameInput);
        return;
      }
      const trimmedCommand = command.trim();
      const trimmedUrl = url.trim();
      const trimmedAuthSecret = authTokenSecret.trim();
      let configText: string;
      if (transport === 'stdio') {
        if (!trimmedCommand) {
          showError(
            t('mcpJsonLintError', { error: t('mcpJsonServerNeedsCommand') }),
            commandInput,
          );
          return;
        }
        const argsResult = parseJsonField(args);
        if (!argsResult.ok) {
          showError(t('mcpJsonLintError', { error: argsResult.message }), argsInput);
          return;
        }
        if (
          !Array.isArray(argsResult.value) ||
          !argsResult.value.every((value) => typeof value === 'string')
        ) {
          showError(
            t('mcpJsonLintError', { error: t('mcpJsonInvalidArgs') }),
            argsInput,
          );
          return;
        }
        const envResult = parseJsonField(env);
        if (!envResult.ok) {
          showError(t('mcpJsonLintError', { error: envResult.message }), envInput);
          return;
        }
        if (!isStringRecord(envResult.value)) {
          showError(
            t('mcpJsonLintError', { error: t('mcpJsonInvalidEnv') }),
            envInput,
          );
          return;
        }
        configText = JSON.stringify({
          command: trimmedCommand,
          args: argsResult.value,
          env: envResult.value,
        });
      } else {
        configText = JSON.stringify({
          url: trimmedUrl,
          transport,
          ...(trimmedAuthSecret ? { authTokenSecret: trimmedAuthSecret } : {}),
        });
      }
      const payload = `{"mcpServers":{${JSON.stringify(trimmedName)}:${configText}}}`;
      const result = validateMcpJson(payload);
      if (!result.valid) {
        const error = result.error ?? '';
        const target = error.includes(t('mcpJsonInvalidArgs'))
          ? argsInput
          : error.includes(t('mcpJsonInvalidEnv'))
            ? envInput
            : error.includes(t('mcpJsonInvalidRemote'))
              ? transport === 'stdio'
                ? commandInput
                : urlInput
              : error.includes(t('mcpJsonServerNeedsCommand'))
                ? transport === 'stdio'
                  ? commandInput
                  : nameInput
                : undefined;
        showError(
          t('mcpJsonLintError', { error: error ? formatUserFacingDetail(error) : error }),
          target,
        );
        return;
      }
      const data = result.data as {
        mcpServers: Record<string, Omit<MCPServerConfig, 'name'>>;
      };
      const [serverName, config] = Object.entries(data.mcpServers)[0] ?? [];
      if (!serverName || !config) {
        showError(t('settingsServerNameRequired'), nameInput);
        return;
      }
      if (!this.onDraft({ name: serverName, ...config, command: config.command ?? '' })) {
        showError(t('settingsServerNameExists'), nameInput);
        return;
      }
      feedback.setText('');
      this.close();
    };

    const actions = form.createDiv({ cls: 'superpower-inside-modal-actions' });
    createButton(actions, {
      label: t('cancel'),
      variant: 'secondary',
      type: 'button',
      onClick: () => this.close(),
    });
    createButton(actions, {
      label: t('settingsKeepDraft'),
      variant: 'primary',
      type: 'submit',
      onClick: (event) => {
        event.preventDefault();
        submitServer();
      },
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      submitServer();
    });

    nameInput.addEventListener('input', () => {
      name = nameInput.value;
      clearError();
    });
    urlInput.addEventListener('input', () => {
      url = urlInput.value;
      clearError();
    });
    commandInput.addEventListener('input', () => {
      command = commandInput.value;
      clearError();
    });
    argsInput.addEventListener('input', () => {
      args = argsInput.value;
      clearError();
    });
    envInput.addEventListener('input', () => {
      env = envInput.value;
      clearError();
    });
    transportSelect.addEventListener('change', () => {
      transport = transportSelect.value as ServerTransport;
      clearError();
      refreshTransport();
    });

    refreshTransport();

    nameInput.focus();
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
