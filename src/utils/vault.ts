import type { Vault, DataAdapter, EventRef } from 'obsidian';
import { getFrontMatterInfo, parseYaml, TFile, TFolder } from 'obsidian';
import { t } from '../i18n';
import {
  decodeSourceBytesRust,
  TEXT_DECODER_VERSION,
  isExcludedPathRust,
  countFilesByExtensionsRust,
  planExcludePathMetadataRust,
  planExcludeExtensionMetadataRust,
  isExcludedExtRust,
  isSearchFrontmatterExcludedRust,
  planSearchFileContentProbeIndicesRust,
  planSearchFileIndexabilityRust,
  planSearchIndexingManifestRust,
  planSearchFileTypeSummaryRust,
  type RustSearchFileEligibilityInput,
  type RustSearchFileIndexabilityPlan,
  type RustSearchFileTextProbeInput,
  type RustSourceRevision,
} from '../core/rust-core';
import type { SearchConfig, ChatConfig } from '../settings';
import { normalizeRustIndices, selectByRustIndices } from './rust-index-plan';

export interface SearchFileTypeCount {
  extension: string;
  label: string;
  count: number;
}

export interface SearchExcludeRecommendation extends SearchFileTypeCount {
  reason: string;
}

export interface SearchFileTypeSummary {
  targetTypes: SearchFileTypeCount[];
  excludeRecommendations: SearchExcludeRecommendation[];
  totalTargetFiles: number;
}

export type ExcludePathEntryKind = 'folder' | 'pattern';

export interface ExcludePathMatch {
  path: string;
  fileCount: number;
  sizeBytes: number;
  latestMtimeMs: number | null;
}

export interface ExcludePathMetadata {
  entry: string;
  kind: ExcludePathEntryKind;
  displayPath: string;
  exists: boolean;
  matches: ExcludePathMatch[];
  matchCount: number;
  totalFileCount: number;
  totalSizeBytes: number;
  latestMtimeMs: number | null;
}

export interface ExcludeExtensionMatch {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface ExcludeExtensionMetadata {
  entry: string;
  extension: string;
  displayExtension: string;
  matchCount: number;
  totalSizeBytes: number;
  latestMtimeMs: number | null;
  matches: ExcludeExtensionMatch[];
}

export interface ExcludeFilePathMetadata {
  entry: string;
  displayPath: string;
  exists: boolean;
  sizeBytes: number;
  mtimeMs: number;
  extension: string;
}

const DEFAULT_EXCLUDE_PATHS = [
  '.superpower-inside',
  '.git',
  'node_modules',
  'attachments',
  '.venv',
  '__pycache__',
  '.codegraph',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.playwright-mcp',
  '.playwright-cli',
];

export interface SearchFileFailure {
  file: TFile;
  reason: string;
}

/** 본문 없는 단일 스캔 manifest. 허용 자료 수는 candidates + failures이며 제외와 바이너리는 별도다. */
export interface SearchFileInventory {
  candidates: TFile[];
  failures: SearchFileFailure[];
  emptyFiles: TFile[];
  policyExcluded: TFile[];
  unsupported: TFile[];
  totalVaultFiles: number;
}

export type SearchIndexingVerdict =
  | { kind: 'candidate' | 'policy-excluded' | 'unsupported'; mtime: number; size: number }
  | { kind: 'failed'; mtime: number; size: number; reason: string };

/** 후보는 아직 byte 검증 전입니다. 일반 inventory API의 검증 의미와 구별합니다. */
export interface SearchIndexingManifest extends SearchFileInventory {
  verification: 'metadata-only';
  verdicts: Map<string, SearchIndexingVerdict>;
  isCurrent(): boolean;
}

const indexingManifestOwners = new WeakMap<
  SearchIndexingManifest,
  { current(): boolean; snapshots: Map<TFile, SearchProbeSnapshot> }
>();

export function getSearchIndexingManifest(
  vault: Vault,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): SearchIndexingManifest {
  const files = vault.getFiles();
  const policy = readSearchEligibilityPolicy(vault, searchConfig, chatConfig);
  const cache = getSearchEligibilityCache(vault);
  const revision = cache.revision;
  const snapshots = files.map(probeSnapshot);
  const plan = planSearchIndexingManifestRust(
    files.map(toSearchFileEligibilityInput),
    policy.excludePaths,
    policy.excludeExts,
  );
  if (!plan) throw new Error('Rust source indexing manifest is unavailable (regenerate WASM).');
  const ownerCurrent = (): boolean =>
    !cache.disposed &&
    cache.revision === revision &&
    JSON.stringify(policy) ===
      JSON.stringify(readSearchEligibilityPolicy(vault, searchConfig, chatConfig));
  const manifest: SearchIndexingManifest = {
    verification: 'metadata-only',
    verdicts: new Map(),
    candidates: selectByRustIndices(files, plan.candidateIndices, { dedupe: true }),
    failures: plan.failures.map(({ index, reason }) => ({ file: files[index], reason })),
    emptyFiles: selectByRustIndices(files, plan.emptyIndices, { dedupe: true }),
    policyExcluded: selectByRustIndices(files, plan.policyExcludedIndices, { dedupe: true }),
    unsupported: [],
    totalVaultFiles: files.length,
    isCurrent: () => {
      const live = vault.getFiles();
      return (
        cache.reusable &&
        ownerCurrent() &&
        files.length === live.length &&
        snapshots.every(
          (snapshot, index) =>
            live[index] === snapshot.file &&
            sameProbeSnapshot(snapshot, probeSnapshot(snapshot.file)),
        )
      );
    },
  };
  indexingManifestOwners.set(manifest, {
    current: ownerCurrent,
    snapshots: new Map(snapshots.map((snapshot) => [snapshot.file, snapshot])),
  });
  // metadata-only는 새 byte I/O를 하지 않지만 같은 이벤트 owner의 실제 verdict는 재사용합니다.
  if (cache.reusable)
    manifest.candidates = manifest.candidates.filter((file) => {
      const entry = cache.entries.get(file.path);
      if (!entry?.verdict?.reusable || !sameProbeSnapshot(entry.snapshot, probeSnapshot(file)))
        return true;
      const verdict = entry.verdict;
      if (verdict.reason === 'binary') {
        manifest.unsupported.push(file);
        return false;
      }
      if (verdict.textValid) {
        const excluded = isSearchFrontmatterExcludedRust(verdict.metadata.frontmatter);
        if (excluded === true) {
          manifest.policyExcluded.push(file);
          return false;
        }
        if (excluded === false)
          manifest.verdicts.set(file.path, {
            kind: 'candidate',
            mtime: file.stat.mtime,
            size: file.stat.size,
          });
      }
      return true;
    });
  return manifest;
}

/** 경로·확장자·민감 파일 정책만 확인합니다. YAML은 준비한 현재 본문으로 별도 검사합니다. */
export function isSearchFileMetadataExcluded(
  vault: Vault,
  file: TFile,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): boolean {
  const policy = readSearchEligibilityPolicy(vault, searchConfig, chatConfig);
  const plan = planSearchIndexingManifestRust(
    [toSearchFileEligibilityInput(file)],
    policy.excludePaths,
    policy.excludeExts,
  );
  if (!plan) throw new Error('Rust source policy is unavailable.');
  return plan.policyExcludedIndices.length > 0;
}

/** 목록의 모든 파일을 파일별 호출 대신 한 번의 정책 계획으로 필터합니다. */
export function getSearchMetadataEligibleFiles(
  vault: Vault,
  files: readonly TFile[],
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): TFile[] {
  const policy = readSearchEligibilityPolicy(vault, searchConfig, chatConfig);
  const plan = planSearchIndexingManifestRust(
    files.map(toSearchFileEligibilityInput),
    policy.excludePaths,
    policy.excludeExts,
  );
  if (!plan) throw new Error('Rust source policy is unavailable.');
  const excluded = new Set(plan.policyExcludedIndices);
  return files.filter((_, index) => !excluded.has(index));
}

export function getSearchPreparedContentVerdict(
  vault: Vault,
  file: TFile,
  content: string,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): { kind: 'candidate' | 'policy-excluded' | 'failed'; reason?: string } {
  if (isSearchFileMetadataExcluded(vault, file, searchConfig, chatConfig))
    return { kind: 'policy-excluded' };
  const metadata = parseSearchFrontmatterContent(file, content);
  if (metadata.frontmatterUnreadable) return { kind: 'failed', reason: 'frontmatter-unreadable' };
  const excluded = isSearchFrontmatterExcludedRust(metadata.frontmatter);
  if (excluded === null) return { kind: 'failed', reason: 'frontmatter-unavailable' };
  return { kind: excluded ? 'policy-excluded' : 'candidate' };
}

export function recordSearchIndexingVerdict(
  inventory: SearchFileInventory | undefined,
  file: TFile,
  verdict: Omit<SearchIndexingVerdict, 'mtime' | 'size'> & { reason?: string },
): void {
  if (!inventory || !('verification' in inventory) || inventory.verification !== 'metadata-only')
    return;
  const manifest = inventory as SearchIndexingManifest;
  const owner = indexingManifestOwners.get(manifest);
  const snapshot = owner?.snapshots.get(file);
  if (!owner?.current() || !snapshot || !sameProbeSnapshot(snapshot, probeSnapshot(file))) return;
  if (verdict.kind === 'failed')
    manifest.verdicts.set(file.path, {
      kind: 'failed',
      mtime: file.stat.mtime,
      size: file.stat.size,
      reason: verdict.reason ?? 'preparation-failed',
    });
  else
    manifest.verdicts.set(file.path, {
      kind: verdict.kind,
      mtime: file.stat.mtime,
      size: file.stat.size,
    });
} /** 완료 proof에는 모든 후보가 실제 판정되고 같은 이벤트 epoch인 경우만 반환합니다. */
export function getSettledSearchIndexingInventory(
  manifest: SearchIndexingManifest,
): SearchFileInventory | null {
  if (!manifest.isCurrent()) return null;
  const inventory: SearchFileInventory = {
    candidates: [],
    failures: [...manifest.failures],
    emptyFiles: [...manifest.emptyFiles],
    policyExcluded: [...manifest.policyExcluded],
    unsupported: [...manifest.unsupported],
    totalVaultFiles: manifest.totalVaultFiles,
  };
  for (const file of manifest.candidates) {
    const verdict = manifest.verdicts.get(file.path);
    if (!verdict || verdict.mtime !== file.stat.mtime || verdict.size !== file.stat.size)
      return null;
    if (verdict.kind === 'failed') inventory.failures.push({ file, reason: verdict.reason });
    else if (verdict.kind === 'candidate') inventory.candidates.push(file);
    else if (verdict.kind === 'unsupported') inventory.unsupported.push(file);
    else inventory.policyExcluded.push(file);
  }
  return inventory;
}

export async function getSearchFileInventory(
  vault: Vault,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): Promise<SearchFileInventory> {
  const files = vault.getFiles();
  const plan = await planSearchFileIndexability(vault, files, () =>
    readSearchEligibilityPolicy(vault, searchConfig, chatConfig),
  );
  return {
    candidates: selectByRustIndices(files, plan.candidateIndices, { dedupe: true }),
    failures: plan.failures.map(({ index, reason }) => ({ file: files[index], reason })),
    emptyFiles: selectByRustIndices(files, plan.emptyIndices, { dedupe: true }),
    policyExcluded: selectByRustIndices(files, plan.policyExcludedIndices, { dedupe: true }),
    unsupported: selectByRustIndices(files, plan.unsupportedIndices, { dedupe: true }),
    totalVaultFiles: files.length,
  };
}

export async function getSearchCandidateFiles(
  vault: Vault,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): Promise<TFile[]> {
  try {
    return (await getSearchFileInventory(vault, searchConfig, chatConfig)).candidates;
  } catch (error) {
    // 기존 후보 API의 dispose 중 빈 목록 계약만 유지하고 manifest/status는 취소를 전파한다.
    if (error instanceof DOMException && error.name === 'AbortError') return [];
    throw error;
  }
}

export async function isSearchCandidateFile(
  vault: Vault,
  file: TFile,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): Promise<boolean> {
  const plan = await planSearchFileIndexability(vault, [file], () =>
    readSearchEligibilityPolicy(vault, searchConfig, chatConfig),
  );
  return selectByRustIndices([file], plan.candidateIndices, { dedupe: true }).length === 1;
}

export async function isSearchIndexableFile(vault: Vault, file: TFile): Promise<boolean> {
  const plan = await planSearchFileIndexability(vault, [file], () => ({
    excludePaths: [],
    excludeExts: [],
  }));
  return selectByRustIndices([file], plan.candidateIndices, { dedupe: true }).length === 1;
}

/**
 * 사용자가 직접 지정한 파일을 읽을 수 있는지 확인합니다.
 *
 * 확장자 제외는 자동 검색·인덱싱 범위를 줄이는 설정이므로 명시 참조에는 적용하지 않습니다.
 * 경로 제외·민감 파일·YAML 제외·크기·이진 형식 제한은 그대로 유지합니다.
 */
export async function isExplicitSearchReadAllowed(
  vault: Vault,
  file: TFile,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): Promise<boolean> {
  if (
    isExcludedPath(file.path, getEffectiveExcludePaths(searchConfig, chatConfig, vault.configDir))
  )
    return false;
  return isSearchIndexableFile(vault, file);
}

/** 개별 작업에서도 경로·확장자·현재 YAML 제외를 다시 확인합니다. */
export async function isSearchFileExcluded(
  vault: Vault,
  file: TFile,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): Promise<boolean> {
  if (
    isExcludedPath(
      file.path,
      getEffectiveExcludePaths(searchConfig, chatConfig, vault.configDir),
    ) ||
    isExcludedExt(file.path, searchConfig.excludeExts)
  )
    return true;
  const metadata = await readSearchFrontmatter(vault, file);
  return (
    metadata.frontmatterUnreadable === true ||
    isSearchFrontmatterExcludedRust(metadata.frontmatter) !== false
  );
}
export async function getSearchFileTypeSummary(
  vault: Vault,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
): Promise<SearchFileTypeSummary> {
  const plan = await planSearchFileIndexability(vault, vault.getFiles(), () =>
    readSearchEligibilityPolicy(vault, searchConfig, chatConfig),
  );
  const summary = planSearchFileTypeSummaryRust(plan.summaryInputs, t('noExtensionLabel'));
  if (!summary) throw new Error('Rust file type summary is unavailable.');
  return {
    ...summary,
    excludeRecommendations: summary.excludeRecommendations.map(localizeSearchExcludeRecommendation),
  };
}

export function isExcludedPath(filePath: string, patterns: readonly string[]): boolean {
  const rustResult = isExcludedPathRust(filePath, patterns);
  return rustResult ?? false;
}

/**
 * 파일 확장자가 제외 목록에 있는지 확인합니다.
 */
export function isExcludedExt(filePath: string, excludeExts: string[]): boolean {
  const normalizedKeys = excludeExts.map((extension) =>
    extension.trim().toLowerCase().replace(/^\./, ''),
  );
  const normalizedFilePath = filePath.trim();

  const rustResult = isExcludedExtRust(normalizedFilePath, normalizedKeys);
  if (rustResult !== null) return rustResult;

  const pathExt = getPathExtension(normalizedFilePath).trim().toLowerCase();
  const normalizedPathExt = pathExt.startsWith('.') ? pathExt.slice(1) : pathExt;
  return normalizedKeys.includes(normalizedPathExt);
}

export function countFilesByExtensions(
  vault: Vault,
  extensions: readonly string[],
  excludePaths: readonly string[] = [],
): Record<string, number> {
  const normalizedKeys = extensions
    .map((extension) => extension.trim().toLowerCase().replace(/^\./, ''))
    .filter((extension): extension is string => extension.length > 0);
  const fileExtensions = vault
    .getFiles()
    .filter((file) => isExcludedPathRust(file.path, excludePaths) === false)
    .map((file) => file.extension);

  const rustResult = countFilesByExtensionsRust(fileExtensions, normalizedKeys);
  if (rustResult !== null) return rustResult;

  const counts: Record<string, number> = {};
  for (const extension of normalizedKeys) {
    counts[extension] = 0;
  }
  for (const fileExtension of fileExtensions) {
    const normalizedExtension = fileExtension.trim().toLowerCase();
    const noDot = normalizedExtension.startsWith('.')
      ? normalizedExtension.slice(1)
      : normalizedExtension;
    if (noDot && Object.hasOwn(counts, noDot)) {
      counts[noDot] += 1;
    }
  }

  return counts;
}

/**
 * 설정의 제외 경로 항목 하나에 대해 팝오버가 표시할 메타데이터를 계산합니다.
 *
 * 매칭·집계·정렬은 Rust/WASM이 담당하며, 이 함수는 볼트 API 결과를 wire 형식으로
 * 옮기기만 합니다. Rust 코어를 쓸 수 없으면 계산을 대체하지 않고 빈 결과를 돌려줍니다.
 */
export function getExcludePathMetadata(vault: Vault, value: string): ExcludePathMetadata {
  const folders = vault
    .getAllLoadedFiles()
    .filter((entry): entry is TFolder => entry instanceof TFolder)
    .map((folder) => folder.path);
  const files = vault.getFiles().map((file) => ({
    path: file.path,
    sizeBytes: file.stat.size,
    mtimeMs: file.stat.mtime,
  }));

  return (
    planExcludePathMetadataRust(value, folders, files) ?? createEmptyExcludePathMetadata(value)
  );
}

/** Rust 코어를 쓸 수 없을 때 돌려줄 빈 메타데이터입니다. */
function createEmptyExcludePathMetadata(value: string): ExcludePathMetadata {
  return {
    entry: value,
    kind: value.includes('*') || value.includes('?') ? 'pattern' : 'folder',
    displayPath: value.trim(),
    exists: false,
    matches: [],
    matchCount: 0,
    totalFileCount: 0,
    totalSizeBytes: 0,
    latestMtimeMs: null,
  };
}

/**
 * 설정의 제외 확장자 항목 하나에 대해 팝오버가 표시할 메타데이터를 계산합니다.
 *
 * 매칭·집계·정렬은 Rust/WASM이 담당하며, 이 함수는 볼트 API 결과를 wire 형식으로
 * 옮기기만 합니다. Rust 코어를 쓸 수 없으면 계산을 대체하지 않고 빈 결과를 돌려줍니다.
 */
export function getExcludeExtensionMetadata(
  vault: Vault,
  extension: string,
  excludePaths: readonly string[],
): ExcludeExtensionMetadata {
  const files = vault.getFiles().map((file) => ({
    path: file.path,
    sizeBytes: file.stat.size,
    mtimeMs: file.stat.mtime,
  }));

  return (
    planExcludeExtensionMetadataRust(extension, excludePaths, files) ??
    createEmptyExcludeExtensionMetadata(extension)
  );
}

/** Rust 코어를 쓸 수 없을 때 돌려줄 빈 확장자 메타데이터입니다. */
function createEmptyExcludeExtensionMetadata(extension: string): ExcludeExtensionMetadata {
  const normalized = normalizeExcludeExtensionValue(extension);
  return {
    entry: extension,
    extension: normalized,
    displayExtension: normalized.length > 0 ? `*.${normalized}` : extension.trim(),
    matchCount: 0,
    totalSizeBytes: 0,
    latestMtimeMs: null,
    matches: [],
  };
}

/**
 * 제외된 개별 파일 하나의 존재 여부와 TFile 통계를 조회합니다.
 *
 * 파일 탐색과 stat 조회는 호스트 I/O가 담당하며 여러 파일을 집계하지 않습니다.
 * 볼트에서 찾을 수 없으면 존재하지 않는 파일 메타데이터를 돌려줍니다.
 */
export function getExcludeFilePathMetadata(vault: Vault, value: string): ExcludeFilePathMetadata {
  const displayPath = normalizeExcludeDisplayPath(value);
  const entry = displayPath.length > 0 ? vault.getAbstractFileByPath(displayPath) : null;
  const file = entry instanceof TFile ? entry : null;
  const extension = normalizeExcludeExtensionValue(getPathExtension(displayPath));

  if (!file) {
    return {
      entry: value,
      displayPath,
      exists: false,
      sizeBytes: 0,
      mtimeMs: 0,
      extension,
    };
  }

  return {
    entry: value,
    displayPath,
    exists: true,
    sizeBytes: Number.isFinite(file.stat.size) ? file.stat.size : 0,
    mtimeMs: Number.isFinite(file.stat.mtime) ? file.stat.mtime : 0,
    extension,
  };
}

/** 표시용 파일 경로에서 빈 세그먼트와 현재 폴더 표기를 제거합니다. */
function normalizeExcludeDisplayPath(value: string): string {
  return value
    .trim()
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.')
    .join('/');
}

/** 제외 확장자 값을 트림·소문자·선행 점 제거로 정규화합니다. */
function normalizeExcludeExtensionValue(extension: string): string {
  return extension.trim().toLowerCase().replace(/^\.+/, '');
}

function getPathExtension(filePath: string): string {
  const fileName = filePath.split('/').pop() ?? filePath;
  if (!fileName.includes('.') || (fileName.startsWith('.') && fileName.indexOf('.', 1) === -1)) {
    return '';
  }
  return fileName.split('.').pop() ?? '';
}

// 부분 바이트 API가 없어 전체 파일을 읽으므로 최소 안전 큐로 제한합니다.
const VAULT_READ_CONCURRENCY = 1;

type SearchFrontmatter = Pick<
  RustSearchFileEligibilityInput,
  'frontmatter' | 'frontmatterUnreadable'
>;
interface SearchProbeVerdict {
  contentHash?: string;
  sourceMetadataHash?: string;
  readable: boolean;
  textValid: boolean;
  reason?: string;
  metadata: SearchFrontmatter;
  reusable: boolean;
}
interface SearchProbeSnapshot {
  file: TFile;
  path: string;
  extension: string;
  mtime: number;
  size: number;
  decoder: typeof decodeSourceBytesRust;
  decoderVersion: string;
}
interface SearchProbeEntry {
  snapshot: SearchProbeSnapshot;
  result: Promise<SearchProbeVerdict>;
  verdict?: SearchProbeVerdict;
  users: number;
}
interface SearchEligibilityCache {
  sourceEpochs: Map<string, object>;
  entries: Map<string, SearchProbeEntry>;
  refs: EventRef[];
  reusable: boolean;
  disposed: boolean;
  revision: number;
  queue: Promise<void>;
}

// 본문·바이트·디코딩 결과 객체는 저장하지 않는다. 모듈 교체 시 WeakMap도 새로 생성된다.
const searchEligibilityCaches = new WeakMap<Vault, SearchEligibilityCache>();

/** 플러그인 unload에서 호출한다. 구독과 판정을 폐기하고 진행 중인 이전 epoch 게시도 막는다. */
export function disposeSearchFileEligibilityCache(vault: Vault): void {
  const cache = searchEligibilityCaches.get(vault);
  if (!cache) return;
  cache.disposed = true;
  cache.entries.clear();
  cache.sourceEpochs.clear();
  for (const ref of cache.refs) vault.offref(ref);
  cache.refs.length = 0;
  // 진행 중 read가 끝나기 전에 재초기화되어도 같은 vault의 큐 1 상한을 유지한다.
}

function getSearchEligibilityCache(vault: Vault): SearchEligibilityCache {
  const existing = searchEligibilityCaches.get(vault);
  if (existing && !existing.disposed) return existing;
  const cache: SearchEligibilityCache = {
    sourceEpochs: new Map(),
    entries: new Map(),
    refs: [],
    reusable: false,
    disposed: false,
    revision: 0,
    queue: existing?.queue ?? Promise.resolve(),
  };
  searchEligibilityCaches.set(vault, cache);
  // 이벤트를 받을 수 없는 모의/호스트에서는 진행 중 I/O만 합치고 완료 판정은 재사용하지 않는다.
  if (typeof vault.on === 'function' && typeof vault.offref === 'function') {
    const invalidate = (path: string, descendants: boolean) => {
      cache.revision++;
      cache.entries.delete(path);
      cache.sourceEpochs.delete(path);
      if (descendants) {
        for (const key of cache.entries.keys()) {
          if (key.startsWith(`${path}/`)) cache.entries.delete(key);
        }
        for (const key of cache.sourceEpochs.keys()) {
          if (key.startsWith(`${path}/`)) cache.sourceEpochs.delete(key);
        }
      }
    };
    cache.refs.push(
      vault.on('create', (file) => invalidate(file.path, file instanceof TFolder)),
      vault.on('modify', (file) => invalidate(file.path, file instanceof TFolder)),
      vault.on('delete', (file) => invalidate(file.path, file instanceof TFolder)),
      vault.on('rename', (file, oldPath) => {
        invalidate(oldPath, file instanceof TFolder);
        invalidate(file.path, file instanceof TFolder);
      }),
    );
    cache.reusable = true;
  }
  return cache;
}

function probeSnapshot(file: TFile): SearchProbeSnapshot {
  return {
    file,
    path: file.path,
    extension: file.extension,
    mtime: file.stat.mtime,
    size: file.stat.size,
    decoder: decodeSourceBytesRust,
    decoderVersion: TEXT_DECODER_VERSION,
  };
}

function sameProbeSnapshot(left: SearchProbeSnapshot, right: SearchProbeSnapshot): boolean {
  return (
    left.file === right.file &&
    left.path === right.path &&
    left.extension === right.extension &&
    left.mtime === right.mtime &&
    left.size === right.size &&
    left.decoder === right.decoder &&
    left.decoderVersion === right.decoderVersion
  );
}

const unreadableSearchProbe = (reason = 'read-failed'): SearchProbeVerdict => ({
  reason,
  readable: false,
  textValid: false,
  metadata: { frontmatterUnreadable: true },
  reusable: false,
});

export type SearchPreparedSourceRevision = RustSourceRevision & { sourceMetadataHash: string };

export function getSearchPreparedSourceRevision(
  vault: Vault,
  file: TFile,
): SearchPreparedSourceRevision | null {
  const cache = searchEligibilityCaches.get(vault);
  const entry = cache?.entries.get(file.path);
  const verdict = entry?.verdict;
  if (
    !cache?.reusable ||
    cache.disposed ||
    !entry ||
    !verdict?.reusable ||
    !verdict.textValid ||
    !sameProbeSnapshot(entry.snapshot, probeSnapshot(file)) ||
    typeof verdict.contentHash !== 'string' ||
    typeof verdict.sourceMetadataHash !== 'string' ||
    !/^[0-9a-f]{8}$/.test(verdict.contentHash) ||
    !/^[0-9a-f]{8}$/.test(verdict.sourceMetadataHash)
  )
    return null;
  return {
    filePath: file.path,
    sourceMtime: entry.snapshot.mtime,
    sourceSize: entry.snapshot.size,
    contentHash: verdict.contentHash,
    sourceMetadataHash: verdict.sourceMetadataHash,
  };
}

/** 읽기 전에 잡은 fingerprint·이벤트 owner가 살아 있을 때 준비 verdict만 캐시에 게시합니다. */
export function beginSearchPreparedSourceProbe(
  vault: Vault,
  file: TFile,
): (result: {
  text?: string;
  reason?: string;
  contentHash?: string;
  sourceMetadataHash?: string;
}) => void {
  const cache = getSearchEligibilityCache(vault);
  const snapshot = probeSnapshot(file);
  const epoch = cache.sourceEpochs.get(snapshot.path) ?? {};
  cache.sourceEpochs.set(snapshot.path, epoch);
  return (result) => {
    if (
      !cache.reusable ||
      cache.disposed ||
      cache.sourceEpochs.get(snapshot.path) !== epoch ||
      !sameProbeSnapshot(snapshot, probeSnapshot(file))
    )
      return;
    const metadata =
      result.text !== undefined ? parseSearchFrontmatterContent(file, result.text) : {};
    const reason = metadata.frontmatterUnreadable ? 'frontmatter-unreadable' : result.reason;
    // transient I/O·codec·YAML은 다음 호출에서 다시 시도합니다. 확정 binary만 실패 재사용 허용.
    if (reason && reason !== 'binary') {
      const previous = cache.entries.get(snapshot.path);
      if (previous && sameProbeSnapshot(previous.snapshot, snapshot))
        cache.entries.delete(snapshot.path);
      return;
    }
    const verdict: SearchProbeVerdict = {
      readable: true,
      textValid: !reason,
      metadata,
      reusable: true,
      ...(reason ? { reason } : {}),
      ...(result.contentHash !== undefined ? { contentHash: result.contentHash } : {}),
      ...(result.sourceMetadataHash !== undefined
        ? { sourceMetadataHash: result.sourceMetadataHash }
        : {}),
    };
    cache.entries.set(snapshot.path, {
      snapshot,
      result: Promise.resolve(verdict),
      verdict,
      users: 0,
    });
  };
}

async function probeSearchFileBytes(vault: Vault, file: TFile): Promise<SearchProbeVerdict> {
  try {
    const budget = decodeSourceBytesRust(new Uint8Array(), false, file.stat.size);
    if (!budget?.ok) return unreadableSearchProbe(budget?.reason ?? 'decoder-unavailable');
    const bytes = new Uint8Array(await vault.readBinary(file));
    // stat 이후 커진 파일도 Rust 예산으로 재검사해 큰 WASM 복사 전에 사유를 보존한다.
    const actualBudget = decodeSourceBytesRust(new Uint8Array(), false, bytes.byteLength);
    if (!actualBudget?.ok)
      return unreadableSearchProbe(actualBudget?.reason ?? 'decoder-unavailable');
    const markdown = ['md', 'markdown'].includes(file.extension.toLowerCase());
    const decoded = decodeSourceBytesRust(bytes, markdown);
    const metadata =
      markdown && decoded?.ok ? parseSearchFrontmatterContent(file, decoded.text) : {};
    return {
      readable: decoded !== null,
      textValid: decoded?.ok === true && metadata.frontmatterUnreadable !== true,
      ...(!decoded?.ok
        ? { reason: decoded?.reason ?? 'decoder-unavailable' }
        : metadata.frontmatterUnreadable
          ? { reason: 'frontmatter-unreadable' }
          : {}),
      metadata,
      // I/O·코덱·YAML 실패는 같은 stat에서도 복구 후 재시도한다.
      reusable:
        (decoded?.ok === true || decoded?.reason === 'binary') &&
        metadata.frontmatterUnreadable !== true,
    };
  } catch (error) {
    return unreadableSearchProbe(
      error instanceof RangeError
        ? 'memory-budget'
        : error instanceof Error && error.name === 'QuotaExceededError'
          ? 'quota-exceeded'
          : 'read-failed',
    );
  }
}

async function enqueueSearchProbe(
  cache: SearchEligibilityCache,
  probe: () => Promise<SearchProbeVerdict>,
): Promise<SearchProbeVerdict> {
  const previous = cache.queue;
  let release!: () => void;
  cache.queue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    return cache.disposed ? unreadableSearchProbe() : await probe();
  } finally {
    release();
  }
}

async function readCachedSearchProbe(
  vault: Vault,
  file: TFile,
  cache: SearchEligibilityCache,
): Promise<SearchProbeVerdict> {
  const originalPath = file.path;
  const originalExtension = file.extension;
  while (!cache.disposed) {
    const snapshot = probeSnapshot(file);
    let entry = cache.entries.get(snapshot.path);
    if (!entry || !sameProbeSnapshot(entry.snapshot, snapshot)) {
      entry = {
        snapshot,
        users: 0,
        result: enqueueSearchProbe(cache, () =>
          cache.entries.get(snapshot.path) === entry &&
          sameProbeSnapshot(snapshot, probeSnapshot(file))
            ? probeSearchFileBytes(vault, file)
            : Promise.resolve(unreadableSearchProbe()),
        ),
      };
      cache.entries.set(snapshot.path, entry);
    }
    entry.users++;
    const verdict = await entry.result;
    const current =
      cache.entries.get(snapshot.path) === entry &&
      sameProbeSnapshot(snapshot, probeSnapshot(file)) &&
      !cache.disposed;
    entry.users--;
    if (current && verdict.reusable) entry.verdict = verdict;
    if (current && entry.users === 0 && (!cache.reusable || !verdict.reusable)) {
      cache.entries.delete(snapshot.path);
    }
    if (current) return verdict;
    // 삭제/rename된 이전 목록은 닫고, 같은 경로 modify는 새 epoch 판정으로 재시도한다.
    if (
      file.path !== originalPath ||
      file.extension !== originalExtension ||
      !vault.getFiles().includes(file)
    )
      return unreadableSearchProbe();
  }
  return unreadableSearchProbe();
}

function readSearchEligibilityPolicy(
  vault: Vault,
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
) {
  return {
    excludePaths: getEffectiveExcludePaths(searchConfig, chatConfig, vault.configDir),
    excludeExts: [...searchConfig.excludeExts],
  };
}

async function planSearchFileIndexability(
  vault: Vault,
  files: readonly TFile[],
  readPolicy: () => { excludePaths: readonly string[]; excludeExts: readonly string[] },
): Promise<RustSearchFileIndexabilityPlan> {
  if (decodeSourceBytesRust(new Uint8Array(), false) === null)
    throw new Error('Rust source decoder unavailable');
  const cache = getSearchEligibilityCache(vault);
  while (!cache.disposed) {
    const revision = cache.revision;
    const policy = readPolicy();
    const { excludePaths, excludeExts } = policy;
    const liveFiles = new Set(vault.getFiles());
    const inputs = files.map((file) => ({
      ...toSearchFileEligibilityInput(file),
      ...(!liveFiles.has(file) ? { frontmatterUnreadable: true } : {}),
    }));
    const probeIndices = planSearchFileContentProbeIndicesRust(inputs, excludePaths, excludeExts);
    if (!probeIndices) throw new Error('Rust source probe plan is unavailable.');
    const textProbes = await readSearchFileTextProbes(vault, files, probeIndices, inputs, cache);
    // 이미 읽은 앞 파일이 뒤 파일 I/O 중 바뀌어도 이전 판정을 게시하지 않는다.
    if (cache.revision !== revision || JSON.stringify(policy) !== JSON.stringify(readPolicy()))
      continue;
    if (cache.disposed) break;
    const plan = planSearchFileIndexabilityRust(inputs, excludePaths, excludeExts, textProbes);
    if (!plan) throw new Error('Rust source inventory planning failed');
    return plan;
  }
  throw new DOMException('Source inventory disposed', 'AbortError');
}

/** 메타데이터 캐시 갱신 전에도 현재 YAML을 그대로 Rust 경계에 전달합니다. */
async function readSearchFrontmatter(
  vault: Vault,
  file: TFile,
): Promise<Pick<RustSearchFileEligibilityInput, 'frontmatter' | 'frontmatterUnreadable'>> {
  const ext = file.extension.toLowerCase();
  if (ext !== 'md' && ext !== 'markdown') return {};
  let content: string;
  try {
    const budget = decodeSourceBytesRust(new Uint8Array(), false, file.stat.size);
    if (!budget?.ok) return { frontmatterUnreadable: true };
    const decoded = decodeSourceBytesRust(new Uint8Array(await vault.readBinary(file)));
    if (!decoded?.ok) return { frontmatterUnreadable: true };
    content = decoded.text;
  } catch {
    // 제외 속성을 확인할 수 없으면 오래된 인덱스도 검색에 사용하지 않습니다.
    return { frontmatterUnreadable: true };
  }
  return parseSearchFrontmatterContent(file, content);
}

function parseSearchFrontmatterContent(
  file: TFile,
  content: string,
): Pick<RustSearchFileEligibilityInput, 'frontmatter' | 'frontmatterUnreadable'> {
  const ext = file.extension.toLowerCase();
  if (ext !== 'md' && ext !== 'markdown') return {};
  try {
    if (!content.startsWith('---') && !content.startsWith('\uFEFF---'))
      return { frontmatter: null };
    const info = getFrontMatterInfo(content);
    // 구문 오류가 있는 YAML은 제외 속성을 확인할 수 없으므로 후보에서도 차단합니다.
    const frontmatter: unknown = info.exists ? parseYaml(info.frontmatter) : null;
    return { frontmatter };
  } catch {
    return { frontmatterUnreadable: true };
  }
}

/** YAML에서 제외한 문서는 경로·확장자 설정과 독립적으로 읽기 전용 목록에 표시합니다. */
export async function getFrontmatterExcludedFiles(vault: Vault): Promise<TFile[]> {
  const excluded: TFile[] = [];
  const allFiles = vault.getFiles();
  for (let offset = 0; offset < allFiles.length; offset += VAULT_READ_CONCURRENCY) {
    const slice = allFiles.slice(offset, offset + VAULT_READ_CONCURRENCY);
    const results = await Promise.all(
      slice.map(async (file) => ({ file, frontmatter: await readSearchFrontmatter(vault, file) })),
    );
    for (const { file, frontmatter } of results) {
      if (frontmatter.frontmatter === undefined || frontmatter.frontmatterUnreadable) continue;
      const result = isSearchFrontmatterExcludedRust(frontmatter.frontmatter);
      if (result === null) throw new Error('Frontmatter exclusion policy is unavailable.');
      if (result) excluded.push(file);
    }
  }
  return excluded;
}

async function readSearchFileTextProbes(
  vault: Vault,
  files: readonly TFile[],
  probeIndices: readonly number[],
  inputs: RustSearchFileEligibilityInput[],
  cache: SearchEligibilityCache,
): Promise<RustSearchFileTextProbeInput[]> {
  const probes: RustSearchFileTextProbeInput[] = [];
  const normalizedProbeIndices = normalizeRustIndices(probeIndices, files.length, { dedupe: true });
  for (let offset = 0; offset < normalizedProbeIndices.length; offset += VAULT_READ_CONCURRENCY) {
    const slice = normalizedProbeIndices.slice(offset, offset + VAULT_READ_CONCURRENCY);
    const batchProbes = await Promise.all(
      slice.map(async (index): Promise<RustSearchFileTextProbeInput | null> => {
        const file = files[index];
        if (!file) return null;
        const verdict = await readCachedSearchProbe(vault, file, cache);
        const input = inputs[index];
        if (input) Object.assign(input, verdict.metadata);
        return {
          index,
          readable: verdict.readable,
          sample: '',
          textValid: verdict.textValid,
          ...(verdict.reason ? { reason: verdict.reason } : {}),
        };
      }),
    );
    for (const probe of batchProbes) {
      if (probe) probes.push(probe);
    }
  }
  return probes;
}

function toSearchFileEligibilityInput(file: TFile): RustSearchFileEligibilityInput {
  return {
    filePath: file.path,
    fileName: file.name,
    extension: file.extension,
    size: file.stat.size,
  };
}

function localizeSearchExcludeRecommendation(
  recommendation: SearchExcludeRecommendation,
): SearchExcludeRecommendation {
  return {
    ...recommendation,
    reason:
      recommendation.reason === 'too-large'
        ? t('searchExcludeTooLargeReason')
        : t('searchExcludeUnreadableReason'),
  };
}

/**
 * Vault adapter를 통해 JSON 파일을 원자적으로 씁니다.
 * 상위 디렉토리가 없으면 자동으로 생성합니다.
 * temp 파일에 먼저 쓴 후 rename하여 부분 쓰기로 인한 파일 손상을 방지합니다.
 */
export async function writeJsonToVault(
  adapter: DataAdapter,
  path: string,
  data: unknown,
): Promise<void> {
  const dir = path.split('/').slice(0, -1).join('/');
  if (dir) {
    await adapter.mkdir(dir);
  }
  const json = JSON.stringify(data);
  const tmpPath = `${path}.tmp.${Date.now()}`;
  await adapter.write(tmpPath, json);
  try {
    await adapter.rename(tmpPath, path);
  } catch (renameError) {
    try {
      if (await adapter.exists(path)) {
        await adapter.remove(path);
      }
      await adapter.rename(tmpPath, path);
    } catch (fallbackError) {
      try {
        await adapter.remove(tmpPath);
      } catch {
        // temp 파일 정리 실패는 무시
      }
      throw fallbackError instanceof Error ? fallbackError : renameError;
    }
  }
}
export function getEffectiveExcludePaths(
  searchConfig: SearchConfig,
  chatConfig: ChatConfig,
  configDir?: string,
): string[] {
  const paths = [...DEFAULT_EXCLUDE_PATHS];
  const normalizedConfigDir = configDir?.trim();
  if (normalizedConfigDir) {
    paths.push(normalizedConfigDir);
  }
  paths.push(...searchConfig.excludePaths);
  if (searchConfig.excludeChatFolder && chatConfig.saveFolder) {
    if (!paths.includes(chatConfig.saveFolder)) {
      paths.push(chatConfig.saveFolder);
    }
  }
  return paths;
}
