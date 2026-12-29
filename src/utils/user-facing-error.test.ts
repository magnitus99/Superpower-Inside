import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, t } from '../i18n';
import {
  formatUserFacingDetail,
  formatUserFacingError,
  isTransientFileBusyError,
  sanitizeUserFacingText,
} from './user-facing-error';

function codedError(code: string, message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...extra });
}

function expectNoInternalDetails(message: string): void {
  expect(message).not.toMatch(/[A-Za-z]:[\\/]/u);
  expect(message).not.toMatch(/\\\\[^\\\s]+[\\/]/u);
  expect(message).not.toMatch(/(^|\s)\/(?!\/)\S/u);
  expect(message).not.toMatch(/[\r\n]/u);
  expect(message).not.toMatch(/\bat\s+[^\s]+\s*\(/u);
  expect(message).not.toMatch(/node:internal|electron[\\/]|node_modules/u);
  expect(message).not.toMatch(/\b(?:EBUSY|EPERM|EACCES|ENOENT|ENOSPC|EROFS|EIO|ENAMETOOLONG)\b/u);
  expect(message.includes('\u0000')).toBe(false);
}

afterEach(() => {
  setLanguage('en');
});

describe('user-facing error messages', () => {
  it.each([
    ['EBUSY', 'userFacingErrorBusy'],
    ['EPERM', 'userFacingErrorPermission'],
    ['EACCES', 'userFacingErrorPermission'],
    ['ENOENT', 'userFacingErrorNotFound'],
    ['ENOSPC', 'userFacingErrorNoSpace'],
    ['EROFS', 'userFacingErrorReadOnly'],
    ['EIO', 'userFacingErrorIo'],
    ['ENAMETOOLONG', 'userFacingErrorNameTooLong'],
  ] as const)('%s 코드를 현재 언어의 실행 가능한 안내로 바꾼다', (code, key) => {
    for (const language of ['ko', 'en'] as const) {
      setLanguage(language);
      const message = formatUserFacingError(
        codedError(code, `${code}: failed, open 'C:\\Users\\Synthetic Vault\\note.md'`),
      );
      expect(message).toBe(t(key));
      expectNoInternalDetails(message);
      expect(message).not.toContain('Synthetic Vault');
    }
  });

  it.each([
    [
      "EBUSY: resource busy or locked, rename 'C:\\Users\\Synthetic\\note.md' -> 'D:\\Backup\\note.md'",
      'userFacingErrorBusy',
    ],
    [
      'The process cannot access the file because it is being used by another process.',
      'userFacingErrorBusy',
    ],
    ['Device or resource busy', 'userFacingErrorBusy'],
    ['Operation not permitted', 'userFacingErrorPermission'],
    ['EACCES: permission denied, open /home/synthetic/note.md', 'userFacingErrorPermission'],
    ['Access is denied.', 'userFacingErrorPermission'],
    ['No such file or directory', 'userFacingErrorNotFound'],
    ['The system cannot find the file specified.', 'userFacingErrorNotFound'],
    ['No space left on device', 'userFacingErrorNoSpace'],
    ['There is not enough space on the disk.', 'userFacingErrorNoSpace'],
    ['Read-only file system', 'userFacingErrorReadOnly'],
    ['The disk is write-protected.', 'userFacingErrorReadOnly'],
    ['Input/output error', 'userFacingErrorIo'],
    ['File name too long', 'userFacingErrorNameTooLong'],
    ['The filename or extension is too long.', 'userFacingErrorNameTooLong'],
  ] as const)('Windows·POSIX 메시지 변형 %s를 매핑한다', (raw, key) => {
    setLanguage('en');
    const message = formatUserFacingError(new Error(raw));
    expect(message).toBe(t(key));
    expectNoInternalDetails(message);
  });

  it('병합된 causes 배열과 AggregateError의 원인에서 오류를 찾는다', () => {
    setLanguage('ko');
    const caused = new Error('outer failure', {
      cause: [new Error('unknown detail'), codedError('EBUSY', 'resource busy or locked')],
    });
    expect(formatUserFacingError(caused)).toBe(t('userFacingErrorBusy'));

    const aggregate = new AggregateError(
      [
        new Error('synthetic'),
        Object.assign(new Error('No such file or directory'), { cause: [{ code: 'ENOENT' }] }),
      ],
      'multiple failures',
    );
    expect(formatUserFacingError(aggregate)).toBe(t('userFacingErrorNotFound'));

    const nestedArray = [new Error('other'), [codedError('ENOSPC', 'disk full')]];
    expect(formatUserFacingError(nestedArray)).toBe(t('userFacingErrorNoSpace'));
  });

  it('알 수 없는 오류는 원문 대신 일반 실패 문구를 쓰고 경로·내부 정보를 노출하지 않는다', () => {
    setLanguage('ko');
    const unknown = new Error(
      "Unexpected failure\n    at Object.<anonymous> (/Users/synthetic/app.js:10:2)\n    at node:internal/process/task_queues:95:5\nC:\\Users\\Synthetic\\vault\\note.md",
    );
    const message = formatUserFacingError(unknown);
    expect(message).toBe(t('userFacingErrorOperationFailed'));
    expectNoInternalDetails(message);
    expect(message).not.toContain('Unexpected failure');
    expect(message).not.toContain('Synthetic');

    setLanguage('en');
    expect(formatUserFacingError('plain synthetic failure')).toBe(
      t('userFacingErrorOperationFailed'),
    );
    expect(formatUserFacingError(null)).toBe(t('userFacingErrorOperationFailed'));
  });

  it('상세 문자열은 경로·스택·줄바꿈·구동 문자·내부 토큰을 제거하고 안전 문구는 보존한다', () => {
    setLanguage('ko');
    const raw =
      "Error: EPERM: operation not permitted, rename 'C:\\Users\\Synthetic\\note.md' -> '\\\\server\\share\\note.md'\n    at rename (node:internal/fs/promises:12:3)\n/Users/synthetic/vault";
    const message = formatUserFacingDetail(raw);
    expect(message).toBe(t('userFacingErrorPermission'));
    expectNoInternalDetails(message);

    const safe = '모델을 찾을 수 없습니다 (404)';
    expect(formatUserFacingDetail(safe)).toBe(safe);
    expect(
      formatUserFacingDetail("Could not read 'C:\\Users\\Synthetic Vault\\note.md'"),
    ).toBe(t('userFacingErrorOperationFailed'));
    expect(formatUserFacingDetail('failed\n    at fs.readFileSync (node:internal/fs:1:2)')).toBe(
      t('userFacingErrorOperationFailed'),
    );

    const sanitized = sanitizeUserFacingText(
      "Could not read C:\\Users\\Synthetic Vault\\note.md at /home/user/note.md\n    at fs.readFileSync (node:internal/fs:1:2)\nEBUSY",
      '',
    );
    expect(sanitized).not.toMatch(/[A-Za-z]:[\\/]/u);
    expect(sanitized).not.toMatch(/\/home\/|\/Users\//u);
    expect(sanitized).not.toContain('node:internal');
    expect(sanitized).not.toContain('EBUSY');
    expect(sanitized).not.toContain('\n');
    expect(sanitized).not.toContain('Synthetic');
    expect(sanitizeUserFacingText('C:\\', 'fallback')).toBe('fallback');
    expect(sanitizeUserFacingText('\\\\server\\share\\note.md', 'fallback')).toBe('fallback');
    expect(sanitizeUserFacingText('/Users/synthetic/note.md', 'fallback')).toBe('fallback');
    expect(sanitizeUserFacingText('Error:\n    at foo (C:\\a.js:1:2)', 'fallback')).toBe('fallback');
  });
});

describe('transient file busy detection', () => {
  it('EBUSY와 Windows 잠금 메시지·병합 원인의 사용 중 오류를 감지한다', () => {
    expect(isTransientFileBusyError(codedError('EBUSY', 'resource busy or locked'))).toBe(true);
    expect(isTransientFileBusyError(new Error('EBUSY: resource busy or locked'))).toBe(true);
    expect(
      isTransientFileBusyError(
        new Error('The process cannot access the file because it is being used by another process.'),
      ),
    ).toBe(true);
    expect(isTransientFileBusyError(new Error('Device or resource busy'))).toBe(true);
    expect(isTransientFileBusyError(new Error('resource temporarily unavailable'))).toBe(true);
    expect(
      isTransientFileBusyError(
        new Error('outer', { cause: [new Error('unknown'), { code: 'EBUSY' }] }),
      ),
    ).toBe(true);
    expect(
      isTransientFileBusyError(new AggregateError([codedError('ERROR_SHARING_VIOLATION', 'x')])),
    ).toBe(true);
  });

  it('권한·없는 파일·일반 오류는 사용 중 오류로 보지 않는다', () => {
    expect(isTransientFileBusyError(codedError('ENOENT', 'no such file or directory'))).toBe(false);
    expect(isTransientFileBusyError(codedError('EPERM', 'operation not permitted'))).toBe(false);
    expect(isTransientFileBusyError(codedError('EACCES', 'permission denied'))).toBe(false);
    expect(isTransientFileBusyError(new Error('synthetic failure'))).toBe(false);
    expect(isTransientFileBusyError(null)).toBe(false);
    expect(isTransientFileBusyError(undefined)).toBe(false);
  });
});
