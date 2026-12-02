import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { discoverCheckFolders, loadCheckDetails, resolveChecks } from '../src/check-library.js';
import { resolveCheckAsset } from '../src/check-assets.js';
import { buildPrompt } from '../src/prompt-template.js';

const registry = { checks: [{ id: 'example', repositories: [], enabled: true }] };

async function setup() {
  const temp = await mkdtemp(join(tmpdir(), 'aghast-assets-'));
  const root = join(temp, 'config');
  const folder = join(root, 'checks', 'example');
  await mkdir(folder, { recursive: true });
  await writeFile(join(temp, 'secret'), 'OUTSIDE-SENTINEL');
  const folders = new Map([['example', folder]]);
  const define = (fields: Record<string, unknown>) => writeFile(join(folder, 'example.json'), JSON.stringify({
    id: 'example', name: 'Example', instructionsFile: 'instructions.md', ...fields,
  }));
  await writeFile(join(folder, 'instructions.md'), '### Valid\nReview the code.');
  return { temp, root, folder, folders, define };
}

describe('layered check asset authorization', () => {
  it('supports an operator-selected config root reached through a junction', async () => {
    const s = await setup();
    try {
      await s.define({});
      const alias = join(s.temp, 'alias');
      await symlink(s.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const folders = await discoverCheckFolders([join(alias, 'checks')], alias);
      const [check] = await resolveChecks(registry, folders, alias);
      assert.equal((await loadCheckDetails(check, '')).content, '### Valid\nReview the code.');
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });

  it('does not discover check definitions through an outside folder link', async () => {
    const s = await setup();
    try {
      const outside = join(s.temp, 'evil');
      await mkdir(outside);
      await writeFile(join(outside, 'evil.json'), JSON.stringify({ id: 'evil', name: 'Evil', instructionsFile: 'secret' }));
      await symlink(outside, join(s.root, 'checks', 'evil'), process.platform === 'win32' ? 'junction' : 'dir');
      const folders = await discoverCheckFolders([join(s.root, 'checks')], s.root);
      assert.ok(!folders.has('evil'));
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });

  it('accepts canonical absolute assets under an aliased config root', async () => {
    const s = await setup();
    try {
      const instructions = await realpath(join(s.folder, 'instructions.md'));
      const rules = join(await realpath(s.root), 'shared.yaml');
      await writeFile(rules, 'rules: []');
      await s.define({ instructionsFile: instructions, checkTarget: {
        type: 'static', discovery: 'semgrep', rules: [rules], config: rules,
      } });
      const alias = join(s.temp, 'alias');
      await symlink(s.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const folders = await discoverCheckFolders([join(alias, 'checks')], alias);
      const [check] = await resolveChecks(registry, folders, alias);
      assert.equal((await loadCheckDetails(check, '')).content, '### Valid\nReview the code.');
      assert.deepEqual(check.checkTarget?.rules, [rules]);
      assert.equal(check.checkTarget?.config, rules);

      // The physical spelling must still undergo the symlink containment check.
      const linked = join(await realpath(s.root), 'linked');
      await symlink(s.temp, linked, process.platform === 'win32' ? 'junction' : 'dir');
      await s.define({ instructionsFile: join(linked, 'secret') });
      await assert.rejects(resolveChecks(registry, folders, alias), /outside the check asset root/);
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });
  it('blocks parent traversal, absolute paths and prefix-sibling paths in every asset field', async () => {
    const s = await setup();
    try {
      const prefixSibling = `${s.root}-other`;
      await mkdir(prefixSibling);
      await writeFile(join(prefixSibling, 'secret'), 'OUTSIDE-SENTINEL');
      for (const path of ['../../../secret', join(s.temp, 'secret'), join(prefixSibling, 'secret')]) {
        for (const fields of [
          { instructionsFile: path },
          { checkTarget: { type: 'static', discovery: 'semgrep', rules: path } },
          { checkTarget: { type: 'static', discovery: 'semgrep', rules: ['instructions.md', path] } },
          { checkTarget: { type: 'static', discovery: 'semgrep', config: path } },
        ]) {
          await s.define(fields);
          await assert.rejects(resolveChecks(registry, s.folders, s.root), /outside the check asset root/);
        }
      }
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });

  it('preserves shared config assets and normalized absolute library paths', async () => {
    const s = await setup();
    try {
      await mkdir(join(s.root, 'shared'));
      await writeFile(join(s.root, 'shared', 'instructions.md'), '### Shared instructions');
      await s.define({ instructionsFile: '../../shared/instructions.md' });
      const [check] = await resolveChecks(registry, s.folders, s.root);
      const details = await loadCheckDetails(check, '');
      const prompt = await buildPrompt(details.content);
      assert.ok(prompt.includes('### Shared instructions'));
      assert.ok(!prompt.includes('OUTSIDE-SENTINEL'));
      assert.equal(check.instructionsFile, resolve(check.instructionsFile!));
      // Direct programmatic callers may still explicitly read their own files.
      const direct = await loadCheckDetails({ id: 'trusted', name: 'Trusted', repositories: [],
        instructionsFile: join(s.temp, 'secret') }, '');
      assert.equal(direct.content, 'OUTSIDE-SENTINEL');
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });

  it('rejects outside directory junctions before reading a secret', async () => {
    const s = await setup();
    try {
      await symlink(s.temp, join(s.folder, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      await s.define({ instructionsFile: 'linked/secret' });
      await assert.rejects(resolveChecks(registry, s.folders, s.root), /outside the check asset root/);
      assert.equal(await readFile(join(s.temp, 'secret'), 'utf8'), 'OUTSIDE-SENTINEL');
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });

  it('rechecks authorization at the instruction read boundary', async () => {
    const s = await setup();
    try {
      await s.define({});
      const [check] = await resolveChecks(registry, s.folders, s.root);
      check.instructionsFile = join(s.temp, 'secret');
      await assert.rejects(loadCheckDetails(check, ''), /outside the check asset root/);
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });

  it('defers nonexistent ordinary assets to existing missing-file validation', async () => {
    const s = await setup();
    try {
      await s.define({ instructionsFile: 'missing/nested.md' });
      const [check] = await resolveChecks(registry, s.folders, s.root);
      await assert.rejects(loadCheckDetails(check, ''), /Failed to load instructions file/);
      assert.equal(await resolveCheckAsset(s.root, s.folder, 'instructions.md', 'test'), await realpath(join(s.folder, 'instructions.md')));
    } finally { await rm(s.temp, { recursive: true, force: true }); }
  });
});
