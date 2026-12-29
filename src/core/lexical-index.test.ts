import { describe, expect, it } from 'vitest';
import {
  RustLexicalVaultIndex,
  tokenizeRust,
  tokenizerVersionRust,
} from './rust-core';

function createIndex(): RustLexicalVaultIndex {
  const version = tokenizerVersionRust();
  expect(version).not.toBeNull();
  const index = RustLexicalVaultIndex.empty(version ?? 0);
  if (!index) throw new Error('lexical index unavailable');
  return index;
}

describe('Rust lexical vault index', () => {
  it('adds passages and ranks a metadata match above a body-only match', () => {
    const index = createIndex();
    try {
      const maintenance = tokenizeRust('maintenance')?.[0] ?? '';
      expect(maintenance.length).toBeGreaterThan(0);
      expect(
        index.addFileText(
          'synthetic/maintenance.md',
          '# Maintenance\n\nPeriodic calibration keeps the system balanced.\n',
          { title: 'Maintenance guide', headings: ['Maintenance'] },
        ),
      ).not.toBeNull();
      expect(
        index.addFileText(
          'synthetic/other.md',
          '# Notes\n\nThis note mentions maintenance only in the body paragraph.\n',
          { title: 'Notes' },
        ),
      ).not.toBeNull();
      expect(index.totalDocuments()).toBe(2);
      expect(index.totalPassages()).toBe(2);

      const result = index.search({
        facets: [{ id: 'f0', terms: [{ term: maintenance }] }],
        limit: 10,
      });
      expect(result).not.toBeNull();
      expect(result?.inventory.documents).toBe(2);
      expect(result?.documents.map((document) => document.path)).toEqual([
        'synthetic/maintenance.md',
        'synthetic/other.md',
      ]);
      expect(result?.passages[0]?.path).toBe('synthetic/maintenance.md');
      expect(result?.passages[0]?.matchedTerms).toContain(maintenance);
    } finally {
      index.dispose();
    }
  });

  it('round-trips prepared bytes into a fresh index', () => {
    const source = createIndex();
    const target = createIndex();
    try {
      const term = tokenizeRust('balance')?.[0] ?? '';
      const prepared = source.addFileText(
        'synthetic/balance.md',
        'Balance improves when every passage is kept aligned.\n',
        { title: 'Balance' },
      );
      expect(prepared).not.toBeNull();
      if (!prepared) return;
      expect(target.addPreparedFile(prepared)).toBe(true);
      expect(target.totalDocuments()).toBe(1);

      const request = { facets: [{ id: 'f0', terms: [{ term }] }], limit: 5 } as const;
      expect(target.search(request)).toEqual(source.search(request));
    } finally {
      source.dispose();
      target.dispose();
    }
  });

  it('exports and imports a compressed global snapshot', () => {
    const source = createIndex();
    const target = createIndex();
    try {
      const term = tokenizeRust('calibration')?.[0] ?? '';
      expect(
        source.addFileText(
          'synthetic/a.md',
          '# Calibration\n\nCalibration keeps the signal stable.\n',
          { title: 'Calibration' },
        ),
      ).not.toBeNull();
      expect(source.addFileText('synthetic/b.md', 'Calibration note B.\n', undefined)).not.toBeNull();
      const snapshot = source.exportSnapshot();
      expect(snapshot).not.toBeNull();
      if (!snapshot) return;
      expect(target.importSnapshot(snapshot)).toBe(true);
      const request = { facets: [{ id: 'f0', terms: [{ term }] }], limit: 10 } as const;
      expect(target.totalDocuments()).toBe(source.totalDocuments());
      expect(target.totalPassages()).toBe(source.totalPassages());
      expect(target.search(request)).toEqual(source.search(request));
      expect(target.importSnapshot(new Uint8Array([0, 1, 2]))).toBe(false);
      expect(target.totalDocuments()).toBe(source.totalDocuments());
    } finally {
      source.dispose();
      target.dispose();
    }
  });

  it('applies allowedPaths, removes sources, and rejects invalid prepared bytes', () => {
    const index = createIndex();
    try {
      const term = tokenizeRust('memory')?.[0] ?? '';
      expect(index.addFileText('scope/a.md', 'Memory note A.\n', undefined)).not.toBeNull();
      expect(index.addFileText('scope/b.md', 'Memory note B.\n', undefined)).not.toBeNull();

      const scoped = index.search({
        facets: [{ id: 'f0', terms: [{ term }] }],
        allowedPaths: ['scope/b.md'],
      });
      expect(scoped?.documents.map((document) => document.path)).toEqual(['scope/b.md']);

      expect(index.search({ facets: [{ id: 'f0', terms: [{ term }] }], allowedPaths: [] })?.documents).toEqual([]);
      expect(index.removeSource('scope/a.md')).toBe(true);
      expect(index.removeSource('scope/a.md')).toBe(false);
      expect(index.search({ facets: [{ id: 'f0', terms: [{ term }] }] })?.documents.map((document) => document.path)).toEqual([
        'scope/b.md',
      ]);

      expect(index.addPreparedFile(new Uint8Array([1, 2, 3]))).toBe(false);
      expect(index.search({ facets: [] })).toBeNull();
    } finally {
      index.dispose();
    }
  });
});
