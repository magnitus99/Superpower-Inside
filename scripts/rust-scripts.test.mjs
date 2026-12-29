import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { it } from 'vitest';

const scripts = dirname(fileURLToPath(import.meta.url));

it('Rust 및 bindgen 버전을 워크스페이스·CLI·CI에서 일치시킨다', async () => {
  const { rustVersion, bindgenVersion, rustTarget } = await import('./rust-tool-versions.mjs');
  const read = (path) => readFileSync(resolve(scripts, '..', path), 'utf8');
  assert.ok(read('rust-toolchain.toml').includes(`channel = "${rustVersion}"`));
  assert.ok(read('rust-toolchain.toml').includes(`targets = ["${rustTarget}"]`));
  assert.ok(read('Cargo.toml').includes(`rust-version = "${rustVersion.replace(/\.0$/u, '')}"`));
  assert.ok(read('crates/core-wasm/Cargo.toml').includes(`wasm-bindgen = "=${bindgenVersion}"`));
  const workflow = read('.github/workflows/quality.yml');
  assert.ok(workflow.includes(`dtolnay/rust-toolchain@${rustVersion}`));
  assert.ok(workflow.includes(`.local/cache/rust/rustup-${rustVersion}`));
  assert.ok(workflow.includes(`wasm-bindgen-cli@${bindgenVersion}`));
  assert.ok(workflow.includes(`targets: ${rustTarget}`));
});
