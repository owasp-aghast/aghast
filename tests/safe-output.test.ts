import { it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runCLI, singleCheckConfigDir } from './cli-test-helpers.js';
import { ensureSafeOutputDirectory, resolveReportDirectory, writeSafeOutput } from '../src/safe-output.js';

async function workspace(t: TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'aghast-safe-output-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function createLink(t: TestContext, target: string, path: string, directory = false): Promise<boolean> {
  try {
    await symlink(target, path, directory ? 'junction' : 'file');
    return true;
  } catch (error) {
    if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
      t.skip('Windows account cannot create symlinks');
      return false;
    }
    throw error;
  }
}

it('writes new reports and replaces an existing regular report without temp remnants', async t => {
  const root = await workspace(t);
  const file = join(root, 'nested', 'results.json');
  await writeSafeOutput(file, 'first', root);
  await writeSafeOutput(file, 'second', root);
  assert.equal(await readFile(file, 'utf8'), 'second');
  assert.deepEqual(await readdir(join(root, 'nested')), ['results.json']);
});

it('checks repository-owned links inside an external output alias target', async t => {
  const root = await workspace(t);
  const repo = join(root, 'checkout');
  const reports = join(repo, 'reports');
  const external = join(root, 'external');
  await mkdir(reports, { recursive: true });
  await mkdir(external);
  const linked = join(repo, 'linked');
  if (!await createLink(t, external, linked, true)) return;
  const indirect = join(root, 'indirect');
  if (!await createLink(t, linked, indirect, true)) return;
  await assert.rejects(resolveReportDirectory(join(indirect, 'new'), repo), /Unsafe output directory/);
  assert.deepEqual(await readdir(external), []);

  for (const [alias, target] of [['internal-alias', reports], ['external-alias', external]]) {
    const path = join(root, alias);
    if (!await createLink(t, target, path, true)) return;
    assert.equal(await resolveReportDirectory(join(path, 'new'), repo), join(await realpath(target), 'new'));
  }
});

for (const dangling of [false, true]) {
  it(`rejects a ${dangling ? 'dangling' : 'live'} report symlink without writing its target`, async t => {
    const root = await workspace(t);
    const victim = join(root, 'victim');
    if (!dangling) await writeFile(victim, 'original');
    const output = join(root, 'results.json');
    if (!await createLink(t, victim, output)) return;
    await assert.rejects(writeSafeOutput(output, 'report', root), /Unsafe output file/);
    if (dangling) await assert.rejects(lstat(victim), { code: 'ENOENT' });
    else assert.equal(await readFile(victim, 'utf8'), 'original');
    assert.equal((await lstat(output)).isSymbolicLink(), true);
  });
}

it('replaces a hard-linked report without changing the other link', async t => {
  const root = await workspace(t);
  const victim = join(root, 'victim');
  const output = join(root, 'results.json');
  await writeFile(victim, 'original');
  await link(victim, output);
  await writeSafeOutput(output, 'report', root);
  assert.equal(await readFile(victim, 'utf8'), 'original');
  assert.equal(await readFile(output, 'utf8'), 'report');
});

it('rejects a linked descendant parent without creating files outside the output root', async t => {
  const root = await workspace(t);
  const outputRoot = join(root, 'repo');
  const outside = join(root, 'outside');
  await mkdir(outputRoot);
  await mkdir(outside);
  if (!await createLink(t, outside, join(outputRoot, 'linked'), true)) return;
  await assert.rejects(writeSafeOutput(join(outputRoot, 'linked', 'results.json'), 'report', outputRoot), /Unsafe output directory/);
  assert.deepEqual(await readdir(outside), []);
});

it('rejects an escaping output path before creating directories', async t => {
  const root = await workspace(t);
  await assert.rejects(ensureSafeOutputDirectory(join(root, '..', 'escaped'), root), /escapes its output root/);
});

it('rejects nonregular destinations and preserves their contents', async t => {
  const root = await workspace(t);
  const output = join(root, 'report');
  await mkdir(output);
  await writeFile(join(output, 'keep'), 'original');
  await assert.rejects(writeSafeOutput(output, 'report', root), /Unsafe output file/);
  assert.equal(await readFile(join(output, 'keep'), 'utf8'), 'original');
  assert.deepEqual(await readdir(root), ['report']);
});

it('validates report parents when the scan and output use different repository aliases', async t => {
  const temp = await mkdtemp(resolve(tmpdir(), 'aghast-report-alias-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await mkdir(resolve(temp, 'repo'));
  const repo = await realpath(resolve(temp, 'repo'));
  const alias = resolve(temp, 'alias');
  const outside = resolve(temp, 'outside');
  await mkdir(outside);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(repo, alias, linkType);
  await symlink(outside, resolve(repo, 'linked'), linkType);
  const scan = (output: string) => runCLI({ AGHAST_MOCK_AI: 'true' },
    [alias, '--config-dir', singleCheckConfigDir, '--output', output]);

  const blocked = await scan(resolve(repo, 'linked', 'new', 'report.json'));
  assert.notEqual(blocked.exitCode, 0);
  assert.match(blocked.stderr, /Unsafe output directory/);
  assert.deepEqual(await readdir(outside), []);
  const output = resolve(repo, 'new', 'report.json');
  const allowed = await scan(output);
  assert.equal(allowed.exitCode, 0, allowed.stderr);
  assert.equal(JSON.parse(await readFile(output, 'utf8')).summary.passedChecks, 1);
});
