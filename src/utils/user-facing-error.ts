import { t } from '../i18n';

type FileErrorKind =
  | 'busy'
  | 'permission'
  | 'notFound'
  | 'noSpace'
  | 'readOnly'
  | 'io'
  | 'nameTooLong';

const KIND_KEYS: Record<FileErrorKind, Parameters<typeof t>[0]> = {
  busy: 'userFacingErrorBusy',
  permission: 'userFacingErrorPermission',
  notFound: 'userFacingErrorNotFound',
  noSpace: 'userFacingErrorNoSpace',
  readOnly: 'userFacingErrorReadOnly',
  io: 'userFacingErrorIo',
  nameTooLong: 'userFacingErrorNameTooLong',
};

const KIND_ORDER: readonly FileErrorKind[] = [
  'busy',
  'permission',
  'readOnly',
  'noSpace',
  'nameTooLong',
  'notFound',
  'io',
];

const CODE_KINDS: Readonly<Record<string, FileErrorKind>> = {
  EBUSY: 'busy',
  EAGAIN: 'busy',
  EWOULDBLOCK: 'busy',
  EPERM: 'permission',
  EACCES: 'permission',
  ENOENT: 'notFound',
  ENOSPC: 'noSpace',
  EROFS: 'readOnly',
  EIO: 'io',
  ENAMETOOLONG: 'nameTooLong',
  ERROR_SHARING_VIOLATION: 'busy',
  ERROR_LOCK_VIOLATION: 'busy',
  ERROR_ACCESS_DENIED: 'permission',
  ERROR_FILE_NOT_FOUND: 'notFound',
  ERROR_PATH_NOT_FOUND: 'notFound',
  ERROR_DISK_FULL: 'noSpace',
  ERROR_HANDLE_DISK_FULL: 'noSpace',
  ERROR_WRITE_PROTECT: 'readOnly',
  ERROR_IO_DEVICE: 'io',
  ERROR_FILENAME_EXCED_RANGE: 'nameTooLong',
};

const EXPLICIT_CODES: readonly string[] = [
  ...Object.keys(CODE_KINDS),
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ECONNABORTED',
  'EEXIST',
  'EISDIR',
  'ENOTDIR',
  'EMFILE',
  'ENFILE',
  'ENOTEMPTY',
];

const CODE_PATTERN = new RegExp(`\\b(?:${EXPLICIT_CODES.join('|')})\\b`, 'gi');

const POSIX_ERRNO_CODES: Readonly<Record<number, string>> = {
  1: 'EPERM',
  2: 'ENOENT',
  5: 'EIO',
  13: 'EACCES',
  16: 'EBUSY',
  28: 'ENOSPC',
  30: 'EROFS',
  36: 'ENAMETOOLONG',
};

const BUSY_PATTERNS: readonly RegExp[] = [
  /\bresource busy or locked\b/i,
  /\bresource temporarily unavailable\b/i,
  /\bdevice or resource busy\b/i,
  /\bbeing used by another (?:process|app|application|program)\b/i,
  /\bused by another (?:process|app|application|program)\b/i,
  /\bcannot access the file because it is being used\b/i,
  /\bsharing violation\b/i,
  /\block violation\b/i,
  /\bfile is (?:in use|locked|busy)\b/i,
  /\bin use by another\b/i,
  /\b(?:app|application|program|process) (?:is )?using (?:the )?file\b/i,
];

const KIND_PATTERNS: Readonly<Record<FileErrorKind, readonly RegExp[]>> = {
  busy: BUSY_PATTERNS,
  permission: [
    /\bpermission denied\b/i,
    /\boperation not permitted\b/i,
    /\baccess is denied\b/i,
    /\baccess denied\b/i,
    /\binsufficient permissions?\b/i,
    /\bno permission\b/i,
    /\bnot authorized to access\b/i,
  ],
  readOnly: [
    /\bread-only file system\b/i,
    /\bread only file system\b/i,
    /\bread-only filesystem\b/i,
    /\bdisk is write[- ]protected\b/i,
    /\bmedia is write[- ]protected\b/i,
    /\bwrite[- ]protected\b/i,
    /\b(?:location|folder|volume|drive|directory) is read[- ]only\b/i,
  ],
  noSpace: [
    /\bno space left on device\b/i,
    /\bnot enough (?:disk )?space\b/i,
    /\bthere is not enough space on the disk\b/i,
    /\bdisk (?:is )?full\b/i,
    /\bstorage (?:is )?full\b/i,
    /\binsufficient (?:disk )?space\b/i,
    /\binsufficient storage\b/i,
    /\bquota exceeded\b/i,
  ],
  nameTooLong: [
    /\bfile ?name(?: or extension)? is too long\b/i,
    /\bfile ?name too long\b/i,
    /\bname too long\b/i,
    /\bexceeds? (?:the )?(?:allowed )?(?:file ?name|path) length\b/i,
  ],
  notFound: [
    /\bno such file or directory\b/i,
    /\b(?:the )?system cannot find the file specified\b/i,
    /\b(?:the )?system cannot find the path specified\b/i,
    /\bfile not found\b/i,
    /\bpath not found\b/i,
    /\bdoes not exist\b/i,
    /\bcould not find (?:the )?(?:file|folder|directory|path)\b/i,
  ],
  io: [
    /\binput\/output error\b/i,
    /\bi\/o error\b/i,
    /\bio error\b/i,
    /\bdisk (?:read|write) error\b/i,
    /\b(?:device|drive) error\b/i,
  ],
};

interface ErrorSignals {
  codes: Set<string>;
  messages: string[];
}

function collectCodesFromText(text: string, codes: Set<string>): void {
  CODE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CODE_PATTERN.exec(text)) !== null) {
    codes.add(match[0].toUpperCase());
  }
}

function collectErrorSignals(error: unknown): ErrorSignals {
  const codes = new Set<string>();
  const messages: string[] = [];
  const seen = new Set<object>();

  const visit = (value: unknown, depth: number): void => {
    if (value === null || value === undefined || depth > 8) return;
    if (typeof value === 'string') {
      messages.push(value);
      collectCodesFromText(value, codes);
      return;
    }
    if (typeof value !== 'object') return;
    if (seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }

    const record = value as Record<string, unknown>;
    if (typeof record.code === 'string') {
      const raw = record.code.trim().toUpperCase();
      if (raw) {
        codes.add(raw);
        collectCodesFromText(raw, codes);
      }
    }
    if (typeof record.errno === 'number' && Number.isFinite(record.errno)) {
      const posixCode = POSIX_ERRNO_CODES[Math.abs(record.errno)];
      if (posixCode) codes.add(posixCode);
    }
    if (typeof record.message === 'string') {
      messages.push(record.message);
      collectCodesFromText(record.message, codes);
    }
    for (const key of ['cause', 'errors', 'error', 'reason', 'detail', 'details']) {
      const nested = record[key];
      if (nested !== undefined) visit(nested, depth + 1);
    }
  };

  visit(error, 0);
  return { codes, messages };
}

function classifyFileError(error: unknown): FileErrorKind | null {
  const { codes, messages } = collectErrorSignals(error);
  const kinds = new Set<FileErrorKind>();
  for (const code of codes) {
    const kind = CODE_KINDS[code];
    if (kind) kinds.add(kind);
  }
  const normalizedMessages = messages.map((message) => message.toLowerCase());
  for (const kind of KIND_ORDER) {
    if (
      KIND_PATTERNS[kind].some((pattern) =>
        normalizedMessages.some((message) => pattern.test(message)),
      )
    ) {
      kinds.add(kind);
    }
  }
  for (const kind of KIND_ORDER) {
    if (kinds.has(kind)) return kind;
  }
  return null;
}

/** 짧게 다시 시도하면 풀릴 수 있는 파일 사용 중 오류인지 판별합니다. */
export function isTransientFileBusyError(error: unknown): boolean {
  const { codes, messages } = collectErrorSignals(error);
  if (
    codes.has('EBUSY') ||
    codes.has('EAGAIN') ||
    codes.has('EWOULDBLOCK') ||
    codes.has('ERROR_SHARING_VIOLATION') ||
    codes.has('ERROR_LOCK_VIOLATION')
  ) {
    return true;
  }
  const normalizedMessages = messages.map((message) => message.toLowerCase());
  return BUSY_PATTERNS.some((pattern) =>
    normalizedMessages.some((message) => pattern.test(message)),
  );
}

function fallbackMessage(): string {
  return t('userFacingErrorOperationFailed');
}

function containsPathLikeText(value: string): boolean {
  return (
    /[A-Za-z]:[\\/]/.test(value) ||
    /\\\\[^\\\s]+[\\/]/.test(value) ||
    /(^|[\s"'([{=,:])\/(?!\/)\S/.test(value) ||
    /[A-Za-z0-9._~-]+[\\/][A-Za-z0-9._~-]+/.test(value) ||
    /\S[\\/]\S/.test(value) ||
    /(^|[\s"'([{])[A-Za-z]:(?=\s|$|[)"\]},.;])/.test(value)
  );
}

function containsUnsafeDetail(value: string): boolean {
  return (
    containsPathLikeText(value) ||
    /[\r\n\u2028\u2029]/.test(value) ||
    /\bat\s+[^\s()]+(?:\s*\([^)]*\)|:\d+:\d+)/i.test(value) ||
    /\b(?:node:|node_modules|processTicksAndRejections|libuv|uv_[a-z_]+)\b/i.test(value) ||
    /\b(?:EBUSY|EPERM|EACCES|ENOENT|ENOSPC|EROFS|EIO|ENAMETOOLONG|ERR_[A-Z0-9_]+|ERROR_[A-Z0-9_]+)\b/.test(
      value,
    )
  );
}

/**
 * 사용자에게 보여 줄 임의 상세 문자열에서 절대 경로·스택 추적·줄바꿈·
 * Node/Electron/os 내부 토큰을 제거합니다. 남는 내용이 없으면 대체 문구를 돌려줍니다.
 */
export function sanitizeUserFacingText(text: string, fallback = ''): string {
  if (typeof text !== 'string') return fallback;
  let value = text.replace(/\r\n?/g, '\n').replace(/[\u2028\u2029]/g, '\n');
  const stackIndex = value.search(/\n\s*at\s+/);
  if (stackIndex >= 0) value = value.slice(0, stackIndex);
  value = value
    .split('\n')
    .filter(
      (line) =>
        !/^\s*at\s+/.test(line) &&
        !/^\s*(?:node:internal|internal\/|electron\/|node_modules[\\/])/i.test(line),
    )
    .join(' ');
  value = value
    .replace(
      /^\s*(?:Uncaught\s+)?(?:[A-Za-z_$][\w.$]*)?Error(?:\s*\[[^\]]*\])?\s*:\s*/i,
      '',
    )
    .replace(/\s+at\s+(?:async\s+)?[^\s()]+(?:\s*\([^)]*\)|:\d+:\d+)/gi, ' ');
  value = value.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, ' ');
  value = value.replace(/\\\\[^\s"'<>|?*]+[\\/][^\s"'<>|?*]*/g, ' ');
  value = value.replace(/[A-Za-z]:[\\/][^\s"'<>|?*]*/g, ' ');
  value = value.replace(
    /(^|[\s"'([{])[A-Za-z]:(?=\s|$|[)"\]},.;])/g,
    '$1 ',
  );
  value = value.replace(/[^\s"'<>|?*()]+\\[^\s"'<>|?*()]+/g, ' ');
  value = value.replace(/(^|[\s"'([{=,:])\/(?!\/)[^\s"'<>|?*]+/g, '$1 ');
  value = value.replace(/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)+/g, ' ');
  value = value.replace(/\S*\/\S*/g, ' ');
  value = value.replace(
    /\b(?:EBUSY|EPERM|EACCES|ENOENT|ENOSPC|EROFS|EIO|ENAMETOOLONG|EAGAIN|EWOULDBLOCK|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ECONNABORTED|EEXIST|EISDIR|ENOTDIR|EMFILE|ENFILE|ENOTEMPTY|ERR_[A-Z0-9_]+|ERROR_[A-Z0-9_]+)\b/gi,
    ' ',
  );
  value = value
    .replace(/\bnode:[^\s)]+/gi, ' ')
    .replace(/\b(?:internal|electron|node_modules)[\\/][^\s)]*/gi, ' ')
    .replace(
      /\b(?:processTicksAndRejections|libuv|uv_[a-z_]+|Promise\.(?:all|allSettled|race)|new Promise)\b/gi,
      ' ',
    )
    .replace(/\b(?:fs|path|os|child_process|electron)\.[A-Za-z_$][\w$]*(?:Sync)?\b/g, ' ')
    .replace(/\b(?:syscall|errno|code)\s*[:=]\s*(?:'[^']*'|"[^"]*"|[^\s,)]+)/gi, ' ')
    .replace(/\b(?:electron|internal)\b/gi, ' ');
  value = value.replace(/\s+/g, ' ').trim();
  value = value.replace(/^[\s,;:·•-]+|[\s,;:·•-]+$/g, '');
  if (
    !value ||
    !/[A-Za-z0-9\u3131-\u318E\uAC00-\uD7A3]/u.test(value) ||
    containsPathLikeText(value)
  ) {
    return fallback;
  }
  return value;
}

/** 알려진 파일/OS 오류를 짧고 실행 가능한 안내로 바꾸고, 나머지는 일반 실패 문구로 대체합니다. */
export function formatUserFacingError(error: unknown): string {
  const kind = classifyFileError(error);
  return kind ? t(KIND_KEYS[kind]) : fallbackMessage();
}

/** 이미 만들어진 사용자용 상세 문구도 경로·스택·내부 토큰을 제거해 안전하게 표시합니다. */
export function formatUserFacingDetail(detail: unknown): string {
  if (detail === null || detail === undefined) return fallbackMessage();
  const kind = classifyFileError(detail);
  if (kind) return t(KIND_KEYS[kind]);
  if (typeof detail === 'string') {
    if (containsUnsafeDetail(detail)) return fallbackMessage();
    return sanitizeUserFacingText(detail, fallbackMessage());
  }
  return formatUserFacingError(detail);
}
