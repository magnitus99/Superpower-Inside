import { beforeEach, describe, expect, it, vi } from 'vitest';

interface MockDocumentState {
  activeElement: MockElement | null;
}

interface MockElementOptions {
  cls?: string | string[];
  text?: string;
  attr?: Record<string, string>;
}

interface MockElement {
  tagName: string;
  value: string;
  textContent: string;
  required: boolean;
  rows: number;
  spellcheck: boolean;
  hidden: boolean;
  disabled: boolean;
  parentElement: MockElement | null;
  children: MockElement[];
  classes: Set<string>;
  attributes: Map<string, string>;
  listeners: Map<string, Array<(event: unknown) => void>>;
  ownerDocument: MockDocumentState;
  classList: {
    add(name: string): void;
    contains(name: string): boolean;
    remove(name: string): void;
    toggle(name: string, force?: boolean): void;
  };
  createDiv(options?: MockElementOptions): MockElement;
  createEl(tag: string, options?: MockElementOptions): MockElement;
  createSpan(options?: MockElementOptions): MockElement;
  empty(): void;
  addClass(name: string): void;
  removeClass(name: string): void;
  toggleClass(name: string, force?: boolean): void;
  setAttribute(key: string, value: string): void;
  getAttribute(key: string): string | null;
  removeAttribute(key: string): void;
  addEventListener(type: string, callback: (event: unknown) => void): void;
  trigger(type: string, event?: unknown): void;
  click(): void;
  focus(): void;
  setText(value: string): void;
}

interface MockSecretLike {
  element: HTMLElement;
  value: string;
  changeHandler?: (value: string) => void;
}

function createMockElement(
  doc: MockDocumentState,
  tag = 'div',
  options: MockElementOptions = {},
): MockElement {
  const el: MockElement = {
    tagName: tag.toLowerCase(),
    value: '',
    textContent: options.text ?? '',
    required: false,
    rows: 0,
    spellcheck: true,
    hidden: false,
    disabled: false,
    parentElement: null,
    children: [],
    classes: new Set<string>(),
    attributes: new Map<string, string>(),
    listeners: new Map<string, Array<(event: unknown) => void>>(),
    ownerDocument: doc,
    get classList() {
      return {
        add: (name: string) => el.classes.add(name),
        contains: (name: string) => el.classes.has(name),
        remove: (name: string) => el.classes.delete(name),
        toggle: (name: string, force?: boolean) => {
          if (force === undefined) {
            if (el.classes.has(name)) el.classes.delete(name);
            else el.classes.add(name);
          } else if (force) el.classes.add(name);
          else el.classes.delete(name);
        },
      };
    },
    createDiv(childOptions = {}) {
      return el.createEl('div', childOptions);
    },
    createEl(tagName: string, childOptions = {}) {
      const child = createMockElement(doc, tagName, childOptions);
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    createSpan(childOptions = {}) {
      return el.createEl('span', childOptions);
    },
    empty() {
      for (const child of el.children) child.parentElement = null;
      el.children = [];
    },
    addClass(name: string) {
      for (const cls of name.split(/\s+/).filter(Boolean)) el.classes.add(cls);
    },
    removeClass(name: string) {
      for (const cls of name.split(/\s+/).filter(Boolean)) el.classes.delete(cls);
    },
    toggleClass(name: string, force?: boolean) {
      el.classList.toggle(name, force);
    },
    setAttribute(key: string, value: string) {
      el.attributes.set(key, value);
    },
    getAttribute(key: string) {
      return el.attributes.get(key) ?? null;
    },
    removeAttribute(key: string) {
      el.attributes.delete(key);
    },
    addEventListener(type: string, callback: (event: unknown) => void) {
      const current = el.listeners.get(type) ?? [];
      current.push(callback);
      el.listeners.set(type, current);
    },
    trigger(type: string, event: unknown = {}) {
      for (const listener of el.listeners.get(type) ?? []) listener(event);
    },
    click() {
      el.trigger('click', { type: 'click', preventDefault: vi.fn() });
    },
    focus() {
      doc.activeElement = el;
    },
    setText(value: string) {
      el.textContent = value;
    },
  };
  if (options.cls) {
    const list = Array.isArray(options.cls) ? options.cls : [options.cls];
    for (const cls of list) el.addClass(cls);
  }
  for (const [key, value] of Object.entries(options.attr ?? {})) {
    el.setAttribute(key, value);
  }
  return el;
}

const state = vi.hoisted(() => ({
  secrets: [] as MockSecretLike[],
}));

vi.mock('obsidian', () => ({
  Modal: class {},
  SecretComponent: class {
    element: HTMLElement;
    value = '';
    changeHandler?: (value: string) => void;
    constructor(_app: unknown, element: HTMLElement) {
      this.element = element;
    }
    setValue(value: string) {
      this.value = value;
      state.secrets.push(this);
      return this;
    }
    onChange(handler: (value: string) => void) {
      this.changeHandler = handler;
      return this;
    }
  },
  setIcon: vi.fn(),
}));

import { setIcon } from 'obsidian';
import { t } from './i18n';
import { McpServerDraftModal } from './settings-mcp-modal';
import type { MCPServerConfig } from './settings';

interface DraftModal {
  app: unknown;
  server: MCPServerConfig | null;
  onDraft: (server: MCPServerConfig) => boolean;
  contentEl: MockElement;
  documentState: MockDocumentState;
  closed: boolean;
  title: string;
  setTitle(value: string): void;
  close(): void;
  onOpen(): void;
  onClose(): void;
}

function descendants(root: MockElement): MockElement[] {
  const result: MockElement[] = [];
  for (const child of root.children) {
    result.push(child, ...descendants(child));
  }
  return result;
}

function byId(root: MockElement, id: string): MockElement {
  const found = descendants(root).find((child) => child.getAttribute('id') === id);
  if (!found) throw new Error(`id를 찾을 수 없습니다: ${id}`);
  return found;
}

function byTagAttr(
  root: MockElement,
  tag: string,
  attr: string,
  value: string,
): MockElement {
  const found = descendants(root).find(
    (child) => child.tagName === tag && child.getAttribute(attr) === value,
  );
  if (!found) throw new Error(`${tag}[${attr}=${value}]를 찾을 수 없습니다`);
  return found;
}

function feedbackText(root: MockElement): string {
  return (
    descendants(root).find((child) => child.getAttribute('role') === 'alert')?.textContent ?? ''
  );
}

function buttonByText(root: MockElement, text: string): MockElement {
  const button = descendants(root).find(
    (child) =>
      child.tagName === 'button' &&
      (child.textContent === text ||
        descendants(child).some((span) => span.textContent === text)),
  );
  if (!button) throw new Error(`버튼을 찾을 수 없습니다: ${text}`);
  return button;
}

function setFieldValue(input: MockElement, value: string): void {
  input.value = value;
  input.trigger('input', { type: 'input' });
}

function openDraft(
  server: MCPServerConfig | null,
  onDraft: (value: MCPServerConfig) => boolean,
) {
  state.secrets = [];
  const documentState: MockDocumentState = { activeElement: null };
  const contentEl = createMockElement(documentState, 'div');
  const instance = Object.create(McpServerDraftModal.prototype) as DraftModal;
  instance.app = {};
  instance.server = server;
  instance.onDraft = onDraft;
  instance.contentEl = contentEl;
  instance.documentState = documentState;
  instance.closed = false;
  instance.title = '';
  instance.setTitle = (value) => {
    instance.title = value;
  };
  instance.close = () => {
    instance.closed = true;
  };
  instance.onOpen();
  return instance;
}

function submitDraft(modal: DraftModal): void {
  const submit = byTagAttr(modal.contentEl, 'button', 'type', 'submit');
  submit.click();
}

beforeEach(() => {
  state.secrets = [];
  vi.clearAllMocks();
});

describe('MCP 서버 초안 편집 모달', () => {
  it('제목·폼·섹션·행 필드 문법과 role=alert 피드백을 구성한다', () => {
    const modal = openDraft(null, () => true);
    expect(modal.title).toBe(t('settingsAddServer'));
    expect(modal.contentEl.classes.has('superpower-inside-mcp-draft')).toBe(true);

    const form = descendants(modal.contentEl).find((child) => child.tagName === 'form');
    expect(form).toBeDefined();
    expect(form?.getAttribute('novalidate')).toBe('true');
    const sectionTitle = descendants(modal.contentEl).find(
      (child) => child.classes.has('superpower-inside-section-title') && child.textContent,
    );
    expect(sectionTitle?.textContent).toBe(t('mcpServersSectionTitle'));
    expect(vi.mocked(setIcon)).toHaveBeenCalledWith(expect.anything(), 'list');

    const name = byId(modal.contentEl, 'superpower-inside-mcp-name');
    expect(name.tagName).toBe('input');
    expect(name.getAttribute('name')).toBe('name');
    expect(name.required).toBe(true);
    expect(name.getAttribute('aria-describedby')).toContain(
      'superpower-inside-mcp-draft-feedback',
    );
    const label = descendants(modal.contentEl).find(
      (child) => child.tagName === 'label' && child.getAttribute('for') === name.getAttribute('id'),
    );
    expect(label?.textContent).toBe(t('settingsServerName'));
    const args = byId(modal.contentEl, 'superpower-inside-mcp-args');
    expect(args.tagName).toBe('textarea');
    expect(args.getAttribute('aria-describedby')).toContain('superpower-inside-mcp-args-help');
    expect(args.getAttribute('aria-describedby')).toContain(
      'superpower-inside-mcp-draft-feedback',
    );
    const feedback = descendants(modal.contentEl).find(
      (child) => child.getAttribute('role') === 'alert',
    );
    expect(feedback?.getAttribute('aria-live')).toBe('assertive');
    expect(feedback?.getAttribute('aria-atomic')).toBe('true');

    const submit = byTagAttr(modal.contentEl, 'button', 'type', 'submit');
    expect(submit.classes.has('is-primary')).toBe(true);
    const cancel = buttonByText(modal.contentEl, t('cancel'));
    expect(cancel.getAttribute('type')).toBe('button');
    expect(cancel.classes.has('is-secondary')).toBe(true);
    expect(modal.documentState.activeElement).toBe(name);
  });

  it('stdio 서버를 이름·명령·인자·환경으로 초안에 반영하고 닫는다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    const name = byId(modal.contentEl, 'superpower-inside-mcp-name');
    const command = byId(modal.contentEl, 'superpower-inside-mcp-command');
    const args = byId(modal.contentEl, 'superpower-inside-mcp-args');
    const env = byId(modal.contentEl, 'superpower-inside-mcp-env');
    setFieldValue(name, 'local-tools');
    setFieldValue(command, 'node');
    setFieldValue(args, '["server.js","--stdio"]');
    setFieldValue(env, '{"TOKEN":"synthetic-secret"}');

    submitDraft(modal);

    expect(added).toHaveBeenCalledExactlyOnceWith({
      name: 'local-tools',
      command: 'node',
      args: ['server.js', '--stdio'],
      env: { TOKEN: 'synthetic-secret' },
    });
    expect(modal.closed).toBe(true);
    expect(feedbackText(modal.contentEl)).toBe('');
  });

  it('전송 방식을 HTTP/SSE로 바꾸면 원격 필드만 보이고 bearer secret 참조를 초안에 넣는다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    const transport = byId(modal.contentEl, 'superpower-inside-mcp-transport');
    const commandRow = byId(modal.contentEl, 'superpower-inside-mcp-command').parentElement?.parentElement;
    const urlRow = byId(modal.contentEl, 'superpower-inside-mcp-url').parentElement?.parentElement;
    expect(commandRow?.classes.has('superpower-inside-hidden')).toBe(false);
    expect(urlRow?.classes.has('superpower-inside-hidden')).toBe(true);

    transport.value = 'http';
    transport.trigger('change');
    expect(commandRow?.classes.has('superpower-inside-hidden')).toBe(true);
    expect(urlRow?.classes.has('superpower-inside-hidden')).toBe(false);

    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-name'), 'remote-tools');
    setFieldValue(
      byId(modal.contentEl, 'superpower-inside-mcp-url'),
      'https://mcp.example/sse-endpoint',
    );
    const secret = state.secrets.at(-1);
    if (!secret) throw new Error('SecretComponent가 없습니다');
    secret.changeHandler?.('mcp-remote-token');

    submitDraft(modal);

    expect(added).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: 'remote-tools',
        url: 'https://mcp.example/sse-endpoint',
        transport: 'http',
        authTokenSecret: 'mcp-remote-token',
      }),
    );
    expect(modal.closed).toBe(true);
  });

  it('빈 이름은 필드 오류로 알리고 초점을 이름 입력에 둔다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    const name = byId(modal.contentEl, 'superpower-inside-mcp-name');
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-command'), 'node');
    setFieldValue(name, '   ');

    submitDraft(modal);

    expect(added).not.toHaveBeenCalled();
    expect(modal.closed).toBe(false);
    expect(feedbackText(modal.contentEl)).toBe(t('settingsServerNameRequired'));
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(modal.documentState.activeElement).toBe(name);
  });

  it('JSON 오류와 이름 충돌은 피드백을 표시하고 모달을 닫지 않는다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => false);
    const modal = openDraft(null, added);
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-name'), 'duplicate-server');
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-command'), 'node');
    const args = byId(modal.contentEl, 'superpower-inside-mcp-args');
    setFieldValue(args, 'not-json');

    submitDraft(modal);
    expect(added).not.toHaveBeenCalled();
    expect(modal.closed).toBe(false);
    expect(feedbackText(modal.contentEl)).toContain(
      t('mcpJsonLintError', { error: '' }).split('{')[0] ?? '',
    );
    expect(args.getAttribute('aria-invalid')).toBe('true');
    expect(modal.documentState.activeElement).toBe(args);

    setFieldValue(args, '[]');
    expect(args.getAttribute('aria-invalid')).toBeNull();
    submitDraft(modal);
    expect(added).toHaveBeenCalledOnce();
    expect(modal.closed).toBe(false);
    expect(feedbackText(modal.contentEl)).toBe(t('settingsServerNameExists'));
    expect(
      byId(modal.contentEl, 'superpower-inside-mcp-name').getAttribute('aria-invalid'),
    ).toBe('true');
  });

  it('인수·환경 JSON 형식 오류는 해당 필드에 연결해 알린다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-name'), 'local-tools');
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-command'), 'node');
    const args = byId(modal.contentEl, 'superpower-inside-mcp-args');
    const env = byId(modal.contentEl, 'superpower-inside-mcp-env');

    setFieldValue(args, '{"not":"array"}');
    submitDraft(modal);
    expect(feedbackText(modal.contentEl)).toContain(t('mcpJsonInvalidArgs'));
    expect(args.getAttribute('aria-invalid')).toBe('true');
    expect(added).not.toHaveBeenCalled();

    setFieldValue(args, '[]');
    setFieldValue(env, '{"KEY":1}');
    submitDraft(modal);
    expect(feedbackText(modal.contentEl)).toContain(t('mcpJsonInvalidEnv'));
    expect(env.getAttribute('aria-invalid')).toBe('true');
    expect(added).not.toHaveBeenCalled();
  });

  it.each([
    new SyntaxError(
      "Unexpected token 'x', \"C:\\Users\\Synthetic Vault\\args.json\" is not valid JSON (EACCES)\n    at JSON.parse (node:internal/process/task_queues:10:2)",
    ),
    new SyntaxError(
      "Unexpected token 'x', \"/Users/synthetic/vault/args.json\" is not valid JSON (EACCES)\n    at JSON.parse (node:internal/process/task_queues:10:2)",
    ),
  ])('JSON 구문 오류의 경로·코드·스택을 필드 피드백에 노출하지 않는다', (syntaxError) => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-name'), 'local-tools');
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-command'), 'node');
    const args = byId(modal.contentEl, 'superpower-inside-mcp-args');
    setFieldValue(args, 'synthetic-lines');
    const parseSpy = vi.spyOn(JSON, 'parse').mockImplementationOnce(() => {
      throw syntaxError;
    });
    try {
      submitDraft(modal);
    } finally {
      parseSpy.mockRestore();
    }

    const feedback = feedbackText(modal.contentEl);
    expect(feedback).toBe(
      t('mcpJsonLintError', { error: t('userFacingErrorPermission') }),
    );
    expect(feedback).not.toMatch(
      /[A-Za-z]:[\\/]|\/Users\/|node:internal|\bEACCES\b|Synthetic|at JSON\.parse|synthetic-lines/u,
    );
    expect(args.getAttribute('aria-invalid')).toBe('true');
    expect(added).not.toHaveBeenCalled();
  });

  it('form submit 이벤트에서도 검증·반영하고 기본 동작을 막는다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-name'), 'local-tools');
    setFieldValue(byId(modal.contentEl, 'superpower-inside-mcp-command'), 'node');
    const form = descendants(modal.contentEl).find((child) => child.tagName === 'form');
    if (!form) throw new Error('폼이 없습니다');
    const preventDefault = vi.fn();
    form.trigger('submit', { type: 'submit', preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(added).toHaveBeenCalledOnce();
    expect(modal.closed).toBe(true);
  });

  it('취소는 저장하지 않고 모달만 닫는다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const modal = openDraft(null, added);
    buttonByText(modal.contentEl, t('cancel')).click();
    expect(added).not.toHaveBeenCalled();
    expect(modal.closed).toBe(true);
  });

  it('기존 SSE 서버를 편집하면 원격 값과 secret 이름을 그대로 채운다', () => {
    const added = vi.fn<(value: MCPServerConfig) => boolean>(() => true);
    const existing: MCPServerConfig = {
      name: 'existing-remote',
      command: '',
      url: 'https://existing.example/sse',
      transport: 'sse',
      authTokenSecret: 'existing-token',
      args: [],
      env: {},
    };
    const modal = openDraft(existing, added);
    expect(modal.title).toBe(t('settingsEditServer'));
    const transport = byId(modal.contentEl, 'superpower-inside-mcp-transport');
    expect(transport.value).toBe('sse');
    const url = byId(modal.contentEl, 'superpower-inside-mcp-url');
    const secret = state.secrets.at(-1);
    expect(url.value).toBe('https://existing.example/sse');
    expect(secret?.value).toBe('existing-token');
    const commandRow = byId(modal.contentEl, 'superpower-inside-mcp-command').parentElement?.parentElement;
    expect(commandRow?.classes.has('superpower-inside-hidden')).toBe(true);

    submitDraft(modal);

    expect(added).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        name: 'existing-remote',
        url: 'https://existing.example/sse',
        transport: 'sse',
        authTokenSecret: 'existing-token',
      }),
    );
    expect(modal.closed).toBe(true);
  });
});
