import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ settings: [] as unknown[] }));

class FakeElement {
  children: FakeElement[] = [];
  listeners = new Map<string, (event: unknown) => void>();
  classes = new Set<string>();
  attributes = new Map<string, string>();
  textContent = '';
  href = '';
  disabled = false;
  ownerDocument: { defaultView: { open: ReturnType<typeof vi.fn> } | null };
  constructor(ownerDocument?: { defaultView: { open: ReturnType<typeof vi.fn> } | null }) {
    this.ownerDocument = ownerDocument ?? { defaultView: null };
  }
  get classList() {
    return {
      toggle: (name: string, force?: boolean) => {
        if (force === undefined) {
          if (this.classes.has(name)) this.classes.delete(name);
          else this.classes.add(name);
        } else if (force) this.classes.add(name);
        else this.classes.delete(name);
      },
      contains: (name: string) => this.classes.has(name),
      add: (name: string) => this.classes.add(name),
    };
  }
  createDiv(
    options: { cls?: string; text?: string; attr?: Record<string, string> } = {},
  ) {
    const child = new FakeElement(this.ownerDocument);
    if (options.cls) child.classes.add(options.cls);
    if (options.text) child.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) {
      child.setAttribute(key, value);
    }
    this.children.push(child);
    return child;
  }
  createEl(tag: string, options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) {
    const child = new FakeElement(this.ownerDocument);
    child.tagName = tag;
    if (options.cls) child.classes.add(options.cls);
    if (options.text) child.textContent = options.text;
    for (const [key, value] of Object.entries(options.attr ?? {})) {
      child.setAttribute(key, value);
    }
    this.children.push(child);
    return child;
  }
  tagName = 'div';
  setText(value: string) {
    this.textContent = value;
  }
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value);
  }
  getAttribute(key: string) {
    return this.attributes.get(key) ?? null;
  }
  removeAttribute(key: string) {
    this.attributes.delete(key);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, listener);
  }
  click() {
    this.listeners.get('click')?.({});
  }
}

vi.mock('obsidian', () => {
  class MockButtonElement {
    classes = new Set<string>();
    listeners = new Map<string, (event: unknown) => void>();
    textContent = '';
    disabled = false;
    attributes = new Map<string, string>();
    get classList() {
      return {
        toggle: (name: string, force?: boolean) => {
          if (force === undefined) {
            if (this.classes.has(name)) this.classes.delete(name);
            else this.classes.add(name);
          } else if (force) this.classes.add(name);
          else this.classes.delete(name);
        },
        contains: (name: string) => this.classes.has(name),
        add: (name: string) => this.classes.add(name),
      };
    }
    setText(value: string) {
      this.textContent = value;
    }
    setAttribute(key: string, value: string) {
      this.attributes.set(key, value);
    }
    getAttribute(key: string) {
      return this.attributes.get(key) ?? null;
    }
    addEventListener(type: string, listener: (event: unknown) => void) {
      this.listeners.set(type, listener);
    }
    click() {
      this.listeners.get('click')?.({});
    }
  }
  class MockSetting {
    settingEl = new MockButtonElement();
    nameEl = new MockButtonElement();
    descEl = new MockButtonElement();
    buttons: Array<{
      buttonEl: MockButtonElement;
      setButtonText(value: string): unknown;
      setDisabled(value: boolean): unknown;
      onClick(callback: () => void): unknown;
    }> = [];
    constructor() {
      state.settings.push(this);
    }
    setName(value: string) {
      this.nameEl.setText(value);
      return this;
    }
    setDesc(value: string) {
      this.descEl.setText(value);
      return this;
    }
    addButton(callback: (button: MockSetting['buttons'][number]) => void) {
      const buttonEl = new MockButtonElement();
      const button = {
        buttonEl,
        setButtonText(value: string) {
          buttonEl.setText(value);
          return button;
        },
        setDisabled(value: boolean) {
          buttonEl.disabled = value;
          return button;
        },
        onClick(listener: () => void) {
          buttonEl.addEventListener('click', listener);
          return button;
        },
      };
      this.buttons.push(button);
      callback(button);
      return this;
    }
  }
  return { Setting: MockSetting };
});

interface SettingElementLike {
  textContent: string;
  disabled: boolean;
  classList: {
    contains(name: string): boolean;
    toggle(name: string, force?: boolean): void;
    add(name: string): void;
  };
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  click(): void;
}

interface SettingButtonLike {
  buttonEl: SettingElementLike;
  setButtonText(value: string): unknown;
  setDisabled(value: boolean): unknown;
  onClick(listener: () => void): unknown;
}

interface SettingLike {
  settingEl: SettingElementLike;
  nameEl: SettingElementLike;
  descEl: SettingElementLike;
  buttons: SettingButtonLike[];
}

import { t } from '../i18n';
import { buildChatGPTLoginSettings } from './chatgpt-login-ui';
import * as chatgptOAuthModule from './chatgpt-oauth';
import { buildGeminiLoginSettings } from './gemini-login-ui';
import * as geminiOAuthModule from './google-gemini-oauth';
import { connectTestChatGPT } from '../test/chatgpt';
import { connectTestGemini } from '../test/gemini';

interface OAuthLike {
  isConnected(profileId: string): boolean;
  disconnect(profileId: string): void;
  startLogin(profileId: string): Promise<{
    url: string;
    completed: Promise<void>;
    cancel(): void;
  }>;
}

type Labels = {
  connected: string;
  disconnected: string;
  signIn: string;
  disconnect: string;
  pending: string;
  cancel: string;
  openBrowser: string;
  failed: string;
};

interface ProviderCase {
  name: string;
  profileId: string;
  oauth: () => OAuthLike;
  connect: (profileId: string) => unknown;
  build: (hostEl: HTMLElement, profileId: string, onChanged: () => Promise<void>) => void;
  labels: Labels;
}

const cases: ProviderCase[] = [
  {
    name: 'ChatGPT',
    profileId: 'chatgpt-profile',
    oauth: () => chatgptOAuthModule.chatGPTOAuth,
    connect: connectTestChatGPT,
    build: buildChatGPTLoginSettings,
    labels: {
      connected: t('chatGPTOAuthConnected'),
      disconnected: t('chatGPTOAuthDisconnected'),
      signIn: t('chatGPTOAuthSignIn'),
      disconnect: t('chatGPTOAuthDisconnect'),
      pending: t('chatGPTOAuthPending'),
      cancel: t('chatGPTOAuthCancel'),
      openBrowser: t('chatGPTOAuthOpenBrowser'),
      failed: t('chatGPTOAuthFailed'),
    },
  },
  {
    name: 'Gemini',
    profileId: 'gemini-profile',
    oauth: () => geminiOAuthModule.googleGeminiOAuth,
    connect: connectTestGemini,
    build: buildGeminiLoginSettings,
    labels: {
      connected: t('geminiOAuthConnected'),
      disconnected: t('geminiOAuthDisconnected'),
      signIn: t('geminiOAuthSignIn'),
      disconnect: t('geminiOAuthDisconnect'),
      pending: t('geminiOAuthPending'),
      cancel: t('geminiOAuthCancel'),
      openBrowser: t('geminiOAuthOpenBrowser'),
      failed: t('geminiOAuthFailed'),
    },
  },
];

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

function createLoginHarness(testCase: ProviderCase, connectedInitially: boolean) {
  state.settings = [];
  testCase.connect(testCase.profileId);
  const oauth = testCase.oauth();
  let connected = connectedInitially;
  const open = vi.fn();
  const root = new FakeElement({ defaultView: { open } });
  const host = {
    createDiv: (options: { cls?: string } = {}) => root.createDiv(options),
    createEl: (tag: string, options: { cls?: string; text?: string; attr?: Record<string, string> } = {}) =>
      root.createEl(tag, options),
    ownerDocument: root.ownerDocument,
  };
  let resolveCompleted!: () => void;
  let rejectCompleted!: (error: Error) => void;
  const completed = new Promise<void>((resolve, reject) => {
    resolveCompleted = resolve;
    rejectCompleted = reject;
  });
  const cancel = vi.fn();
  const login = { url: 'https://auth.example/login', completed, cancel };
  const isConnected = vi.spyOn(oauth, 'isConnected').mockImplementation(() => connected);
  const disconnect = vi.spyOn(oauth, 'disconnect').mockImplementation(() => {
    connected = false;
  });
  const startLogin = vi.spyOn(oauth, 'startLogin').mockResolvedValue(login);
  const onChanged = vi.fn().mockResolvedValue(undefined);
  testCase.build(host as unknown as HTMLElement, testCase.profileId, onChanged);
  const row = state.settings.at(-1) as SettingLike;
  const action = row.buttons[0];
  const cancelButton = row.buttons[1];
  const containerEl = root.children[0];
  const link = containerEl.children.find((child) => child.tagName === 'a') as FakeElement;
  const status = containerEl.children.find(
    (child) => child.getAttribute('role') === 'status',
  ) as FakeElement;
  return {
    root,
    row,
    action,
    cancelButton,
    link,
    status,
    open,
    onChanged,
    isConnected,
    disconnect,
    startLogin,
    login,
    resolveCompleted: () => {
      connected = true;
      resolveCompleted();
    },
    rejectCompleted: (error: Error) => rejectCompleted(error),
    setConnected: (value: boolean) => {
      connected = value;
    },
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  state.settings = [];
});

describe.each(cases.map((testCase) => [testCase.name, testCase] as const))(
  '%s OAuth 로그인 설정 UI',
  (_name, testCase) => {
    it('미연결 상태를 표시하고 로그인 시작·완료 후 연결 상태와 버튼을 갱신한다', async () => {
      const harness = createLoginHarness(testCase, false);

      expect(harness.row.descEl.textContent).toBe(testCase.labels.disconnected);
      expect(harness.action.buttonEl.textContent).toBe(testCase.labels.signIn);
      expect(harness.action.buttonEl.getAttribute('aria-label')).toBe(testCase.labels.signIn);
      expect(harness.cancelButton.buttonEl.classList.contains('is-hidden')).toBe(true);
      expect(harness.link.classList.contains('is-hidden')).toBe(true);
      expect(harness.link.getAttribute('href')).toBeNull();

      harness.action.buttonEl.click();
      await flush();

      expect(harness.startLogin).toHaveBeenCalledExactlyOnceWith(testCase.profileId);
      expect(harness.open).toHaveBeenCalledWith(
        'https://auth.example/login',
        '_blank',
        'noopener,noreferrer',
      );
      expect(harness.link.href).toBe('https://auth.example/login');
      expect(harness.link.classList.contains('is-hidden')).toBe(false);
      expect(harness.cancelButton.buttonEl.classList.contains('is-hidden')).toBe(false);
      expect(harness.action.buttonEl.disabled).toBe(true);
      expect(harness.row.settingEl.getAttribute('aria-busy')).toBe('true');
      expect(harness.status.textContent).toBe(testCase.labels.pending);

      harness.resolveCompleted();
      await flush();

      expect(harness.status.textContent).toBe(testCase.labels.connected);
      expect(harness.onChanged).toHaveBeenCalledOnce();
      expect(harness.row.descEl.textContent).toBe(testCase.labels.connected);
      expect(harness.action.buttonEl.textContent).toBe(testCase.labels.disconnect);
      expect(harness.action.buttonEl.disabled).toBe(false);
      expect(harness.row.settingEl.getAttribute('aria-busy')).toBe('false');
      expect(harness.cancelButton.buttonEl.classList.contains('is-hidden')).toBe(true);
      expect(harness.link.classList.contains('is-hidden')).toBe(true);
      expect(harness.link.getAttribute('href')).toBeNull();
    });

    it('로그인 취소 버튼은 진행 중 로그인을 취소하고 오류를 상태에 표시한다', async () => {
      const harness = createLoginHarness(testCase, false);
      harness.action.buttonEl.click();
      await flush();

      harness.cancelButton.buttonEl.click();
      expect(harness.login.cancel).toHaveBeenCalledOnce();
      harness.rejectCompleted(new DOMException('cancelled by synthetic test', 'AbortError'));
      await flush();

      expect(harness.status.textContent).toBe('cancelled by synthetic test');
      expect(harness.action.buttonEl.disabled).toBe(false);
      expect(harness.cancelButton.buttonEl.classList.contains('is-hidden')).toBe(true);
      expect(harness.onChanged).not.toHaveBeenCalled();
    });

    it('시작 실패 시 오류 메시지를 표시하고 버튼을 다시 활성화한다', async () => {
      const harness = createLoginHarness(testCase, false);
      harness.startLogin.mockRejectedValueOnce(new Error('synthetic login unavailable'));

      harness.action.buttonEl.click();
      await flush();

      expect(harness.status.textContent).toBe('synthetic login unavailable');
      expect(harness.action.buttonEl.disabled).toBe(false);
      expect(harness.action.buttonEl.textContent).toBe(testCase.labels.signIn);
      expect(harness.open).not.toHaveBeenCalled();
      expect(harness.onChanged).not.toHaveBeenCalled();
    });

    it.each([
      [
        "EACCES: permission denied, open 'C:\\Users\\Synthetic Vault\\oauth.json'\n    at async fs.writeFile (node:internal/fs/promises:10:2)",
        'userFacingErrorPermission',
      ],
      [
        "ENOENT: no such file or directory, open '/Users/synthetic/vault/oauth.json'\n    at async fs.readFile (node:internal/fs/promises:10:2)",
        'userFacingErrorNotFound',
      ],
    ] as const)('경로·코드·스택이 포함된 시작 실패는 내부 정보 없이 상태에 표시한다', async (raw, key) => {
      const harness = createLoginHarness(testCase, false);
      harness.startLogin.mockRejectedValueOnce(new Error(raw));

      harness.action.buttonEl.click();
      await flush();

      expect(harness.status.textContent).toBe(t(key));
      expect(harness.status.textContent).not.toMatch(
        /[A-Za-z]:[\\/]|\/Users\/|node:internal|\b(?:ENOENT|EACCES)\b|Synthetic/u,
      );
      expect(harness.action.buttonEl.disabled).toBe(false);
      expect(harness.onChanged).not.toHaveBeenCalled();
    });

    it('연결 상태에서 누르면 연결을 해제하고 변경 콜백 뒤 미연결 UI로 돌아간다', async () => {
      const harness = createLoginHarness(testCase, true);
      expect(harness.row.descEl.textContent).toBe(testCase.labels.connected);
      expect(harness.action.buttonEl.textContent).toBe(testCase.labels.disconnect);

      harness.action.buttonEl.click();
      await flush();

      expect(harness.disconnect).toHaveBeenCalledExactlyOnceWith(testCase.profileId);
      expect(harness.startLogin).not.toHaveBeenCalled();
      expect(harness.onChanged).toHaveBeenCalledOnce();
      expect(harness.row.descEl.textContent).toBe(testCase.labels.disconnected);
      expect(harness.action.buttonEl.textContent).toBe(testCase.labels.signIn);
    });
  },
);
