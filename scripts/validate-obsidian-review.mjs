#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import { ARTIFACT_PATHS } from './artifact-paths.mjs';
import { MAIN_JS_SIZE_LIMIT_BYTES } from './bundle-size-policy.mjs';
import { isReleaseVersion } from './release-version.mjs';

const args = new Set(process.argv.slice(2));
const tagArg = readOption('--tag');
const built = args.has('--built');
const errors = [];

const root = process.cwd();
const manifest = readJson('manifest.json');
const pkg = readJson('package.json');
const versions = readJson('versions.json');
const readme = readText('README.md');
const styles = readText('styles.css');

validateVersionMetadata();
validateTag();
validateManifestDescription();
validateReadmeEnglishIntro();
validateCss();
validateGeneratedWasmDeclarations();
validateBuiltAssets();
validateStaticSourceGuards();

if (errors.length > 0) {
  console.error('Obsidian review gate failed:');
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log('Obsidian review gate passed.');

function readOption(name) {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function readJson(relativePath) {
  return JSON.parse(readText(relativePath));
}

function readText(relativePath) {
  return readFileSync(path.join(root, relativePath), 'utf8');
}

function validateVersionMetadata() {
  if (!isReleaseVersion(manifest.version)) {
    errors.push(`manifest.json version must be plain SemVer x.y.z: ${manifest.version}`);
  }
  if (pkg.version !== manifest.version) {
    errors.push(`package.json version ${pkg.version} must match manifest version ${manifest.version}`);
  }
  if (versions[manifest.version] !== manifest.minAppVersion) {
    errors.push(
      `versions.json must contain "${manifest.version}": "${manifest.minAppVersion}"`,
    );
  }
}

function validateTag() {
  if (!tagArg) return;
  if (tagArg.startsWith('v')) {
    errors.push(`release tag must not start with "v": ${tagArg}`);
  }
  if (tagArg !== manifest.version) {
    errors.push(`release tag ${tagArg} must exactly match manifest version ${manifest.version}`);
  }
}

function validateManifestDescription() {
  if (typeof manifest.description !== 'string' || manifest.description.trim() === '') {
    errors.push('manifest.json description is required');
    return;
  }
  if (/\bObsidian\b/i.test(manifest.description)) {
    errors.push('manifest.json description must not include the word "Obsidian"');
  }
  if (!/[.!?]$/.test(manifest.description.trim())) {
    errors.push('manifest.json description must end with punctuation');
  }
}

function validateReadmeEnglishIntro() {
  const firstParagraphs = readme
    .split(/\n{2,}/)
    .slice(0, 3)
    .join('\n')
    .replace(/```[\s\S]*?```/g, '');
  const latinWords = firstParagraphs.match(/[A-Za-z]{3,}/g) ?? [];
  const hangulWords = firstParagraphs.match(/[가-힣]+/g) ?? [];
  if (latinWords.length < 20 || latinWords.length <= hangulWords.length) {
    errors.push('README must start with an English description before translated sections');
  }
}

function validateCss() {
  const importantLine = findLine(styles, '!important');
  if (importantLine !== -1) {
    errors.push(`styles.css must not use !important at line ${importantLine}`);
  }

  const seenSelectors = new Map();
  for (const selector of extractTopLevelSelectors(styles)) {
    const previousLine = seenSelectors.get(selector.normalized);
    if (previousLine !== undefined) {
      errors.push(
        `styles.css duplicate selector "${selector.display}" at line ${selector.line}; first used at line ${previousLine}`,
      );
    } else {
      seenSelectors.set(selector.normalized, selector.line);
    }
  }
}

function validateBuiltAssets() {
  if (!built) return;
  for (const asset of [
    'manifest.json',
    'main.js',
    'styles.css',
    'pdf-worker.js',
    'pdf-ocr-worker.js',
    'THIRD_PARTY_NOTICES.md',
  ]) {
    if (!existsSync(path.join(root, ARTIFACT_PATHS.plugin, asset))) {
      errors.push(`release asset is missing: ${ARTIFACT_PATHS.plugin}/${asset}`);
    }
  }
  for (const asset of ['manifest.json', 'styles.css', 'THIRD_PARTY_NOTICES.md']) {
    const staged = path.join(root, ARTIFACT_PATHS.plugin, asset);
    if (existsSync(staged) && !readFileSync(staged).equals(readFileSync(path.join(root, asset)))) {
      errors.push(`staged release asset differs from source: ${ARTIFACT_PATHS.plugin}/${asset}`);
    }
  }
  const mainJsPath = path.join(root, ARTIFACT_PATHS.plugin, 'main.js');
  if (existsSync(mainJsPath)) {
    const mainJsBytes = statSync(mainJsPath).size;
    if (mainJsBytes > MAIN_JS_SIZE_LIMIT_BYTES) {
      errors.push(
        `main.js is ${mainJsBytes} bytes and exceeds the ${MAIN_JS_SIZE_LIMIT_BYTES}-byte release limit`,
      );
    }
  }

}

function validateGeneratedWasmDeclarations() {
  const declarationPath = `${ARTIFACT_PATHS.generated}/core-wasm/core_wasm.d.ts`;
  if (!existsSync(path.join(root, declarationPath))) return;
  const declaration = readText(declarationPath);
  const eslintDisableLine = findLine(declaration, 'eslint-disable');
  if (eslintDisableLine !== -1) {
    errors.push(`${declarationPath} must not include eslint-disable at line ${eslintDisableLine}`);
  }
}

function validateStaticSourceGuards() {
  const files = ['main.ts', ...collectSourceFiles('src')];
  const rows = files.flatMap((file) => {
    const source = readFileSync(path.join(root, file), 'utf8');
    return source
      .split('\n')
      .map((line, index) => ({
        file: file.replaceAll('\\', '/'),
        line,
        lineNumber: index + 1,
      }));
  });
  const check = (label, pattern) => {
    for (const row of rows) {
      if (pattern.test(row.line)) {
        errors.push(`${row.file}:${row.lineNumber}: ${label}: ${row.line.trim()}`);
      }
    }
  };
  check('direct style assignment', /\b[A-Za-z0-9_$)\]]+\.style\./);
  check('raw HTML assignment', /\b(innerHTML|outerHTML)\s*=/);
  check('direct heading createEl', /createEl\(\s*['"]h[1-6]['"]/);
  check('hard-coded config folder', /['"]\.obsidian['"]/);
  check('TFile type assertion', /\bas\s+TFile\b/);
  check('permanent vault deletion', /\bvault\.delete\(/);
  check('clickable MCP tool div', /createDiv\(\{\s*cls:\s*['"]superpower-inside-mcp-tool-item/);
  for (const row of rows) {
    if (/\bstyle\s*:/.test(row.line) && !row.line.trim().startsWith('//')) {
      errors.push(`${row.file}:${row.lineNumber}: inline style property: ${row.line.trim()}`);
    }
    if (
      /(?:^|[^\w.])(setTimeout|setInterval|clearTimeout|clearInterval)\s*\(/.test(row.line) ||
      /typeof\s+(setTimeout|setInterval|clearTimeout|clearInterval)\b/.test(row.line)
    ) {
      errors.push(`${row.file}:${row.lineNumber}: global timer API: ${row.line.trim()}`);
    }
  }
  const forbidden = [
    [/\bdocument\.(createElement|createTextNode|createTreeWalker)\b/, 'global document DOM creation'],
    [/\binstanceof\s+HTML(?:Button|Details)?Element\b/, 'cross-window unsafe HTMLElement instanceof'],
    [/\b(?:window\.)?confirm\s*\(/, 'blocking browser confirm'],
    [/\b(?:window\.)?prompt\s*\(/, 'blocking browser prompt'],
    [/\bfetch\s*\(/, 'browser fetch network request'],
    [/MarkdownRenderer\.renderMarkdown\s*\(/, 'deprecated MarkdownRenderer.renderMarkdown'],
    [/\bthis\.display\s*\(/, 'deprecated PluginSettingTab.display refresh call'],
  ];
  for (const row of rows) {
    for (const [pattern, label] of forbidden) {
      if (row.file === 'src/core/pdf-render.ts' && /^\s*fetch\([^)]*\)\s*:/.test(row.line)) continue;
      if (pattern.test(row.line)) {
        errors.push(`${row.file}:${row.lineNumber}: ${label}: ${row.line.trim()}`);
      }
    }
  }
  let tracked = [];
  try {
    tracked = execFileSync(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', 'src/', 'main.ts'],
      { cwd: root, encoding: 'utf8' },
    )
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return;
  }
  for (const file of tracked) {
    const absolute = path.join(root, file);
    if (
      !existsSync(absolute) ||
      !file.endsWith('.ts') ||
      file.endsWith('.test.ts') ||
      file.endsWith('.d.ts') ||
      file === 'src/storage/generated-artifacts.ts'
    )
      continue;
    const source = ts.createSourceFile(file, readFileSync(absolute, 'utf8'), ts.ScriptTarget.Latest, true);
    const aliases = new Set();
    for (const statement of source.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== 'dexie'
      )
        continue;
      const clause = statement.importClause;
      if (clause?.name) aliases.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const binding of bindings.elements) {
          if ((binding.propertyName ?? binding.name).text === 'Dexie') aliases.add(binding.name.text);
        }
      }
    }
    const visit = (node) => {
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && aliases.has(node.expression.text)) {
        errors.push(`${file}: Dexie creation bypasses generated-artifacts registry`);
      }
      if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
        for (const clause of node.heritageClauses ?? []) {
          if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
          for (const type of clause.types) {
            if (ts.isIdentifier(type.expression) && aliases.has(type.expression.text)) {
              errors.push(`${file}: Dexie subclass bypasses generated-artifacts registry`);
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}

function collectSourceFiles(relativePath) {
  const absolute = path.join(root, relativePath);
  const stats = statSync(absolute);
  if (stats.isFile()) {
    return absolute.endsWith('.ts') && !absolute.endsWith('.test.ts') && !absolute.endsWith('.d.ts')
      ? [relativePath.replaceAll('\\', '/')]
      : [];
  }
  return readdirSync(absolute).flatMap((entry) => collectSourceFiles(path.join(relativePath, entry)));
}

function findLine(content, needle) {
  const lines = content.split('\n');
  const index = lines.findIndex((line) => line.includes(needle));
  return index === -1 ? -1 : index + 1;
}

function extractTopLevelSelectors(css) {
  const selectors = [];
  let depth = 0;
  let prelude = '';
  let preludeLine = 1;
  let line = 1;
  let inComment = false;

  for (let index = 0; index < css.length; index += 1) {
    const char = css[index];
    const next = css[index + 1];

    if (char === '\n') line += 1;

    if (inComment) {
      if (char === '*' && next === '/') {
        inComment = false;
        index += 1;
      }
      continue;
    }

    if (char === '/' && next === '*') {
      inComment = true;
      index += 1;
      continue;
    }

    if (depth === 0 && prelude === '' && !/\s/.test(char)) {
      preludeLine = line;
    }

    if (char === '{') {
      if (depth === 0) {
        const selector = prelude.trim();
        if (selector && !selector.startsWith('@')) {
          selectors.push({
            display: selector.replace(/\s+/g, ' '),
            normalized: selector.replace(/\s+/g, ' ').trim(),
            line: preludeLine,
          });
        }
        prelude = '';
      }
      depth += 1;
      continue;
    }

    if (char === '}') {
      depth = Math.max(0, depth - 1);
      if (depth === 0) prelude = '';
      continue;
    }

    if (depth === 0) {
      prelude += char;
    }
  }

  return selectors;
}
