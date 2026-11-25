import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getDiff, parseDiff } from '../src/diff-parser.js';

const execFileAsync = promisify(execFile);

async function withRepository(run: (repo: string) => Promise<void>): Promise<void> {
  const repo = await mkdtemp(join(tmpdir(), 'aghast-diff-security-'));
  try {
    const git = (...args: string[]) => execFileAsync('git', args, { cwd: repo });
    await git('init', '--template=');
    await mkdir(join(repo, 'empty-hooks'));
    await git('config', 'core.hooksPath', join(repo, 'empty-hooks').replaceAll('\\', '/'));
    await git('config', 'user.name', 'Diff test');
    await git('config', 'user.email', 'diff-test@example.invalid');
    await git('config', 'commit.gpgSign', 'false');
    await writeFile(join(repo, 'sample.txt'), 'original\n');
    await git('add', 'sample.txt');
    await git('commit', '-m', 'base');
    await git('branch', 'base');
    await writeFile(join(repo, 'sample.txt'), 'committed change\n');
    await git('add', 'sample.txt');
    await git('commit', '-m', 'change');
    await writeFile(join(repo, 'sample.txt'), 'working tree change\n');
    await run(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

describe('getDiff security', () => {
  it('rejects output redirection without changing the target file', async () => {
    await withRepository(async (repo) => {
      const victim = join(repo, 'victim.txt');
      await writeFile(victim, 'keep this content');
      await assert.rejects(getDiff(repo, `--output=${victim}`), /Invalid diff ref/);
      assert.equal(await readFile(victim, 'utf8'), 'keep this content');
    });
  });

  it('rejects option aliases, control characters, and invalid runtime types before invoking Git', async () => {
    // A nonexistent cwd ensures these errors come from validation, not Git.
    for (const ref of ['--ext-diff', '--no-patch', '-R', '--', '', '  ', 'HEAD\n', 'HEAD\r', 'HEAD\0', 'HEAD\t', undefined, null, 42, {}]) {
      await assert.rejects(getDiff('/nonexistent/aghast-diff-test', ref as string), /Invalid diff ref/);
    }
  });

  it('preserves revision and range semantics and emits parseable patches', async () => {
    await withRepository(async (repo) => {
      for (const ref of ['HEAD', 'HEAD~1', 'base', 'base..HEAD', 'base...HEAD']) {
        const diff = await getDiff(repo, ref);
        assert.equal(parseDiff(diff).has('sample.txt'), true, `patch for ${ref}`);
        assert.ok(!diff.includes('\u001b'), 'machine-readable patch has no ANSI color');
        assert.ok(diff.includes(ref.includes('..') ? '+committed change' : '+working tree change'));
      }
      // This file must not turn the revision into a path-only diff.
      await writeFile(join(repo, 'base'), 'ambiguous file name\n');
      assert.equal(parseDiff(await getDiff(repo, 'base')).has('sample.txt'), true);
      await assert.rejects(getDiff(repo, 'missing-revision'), /git diff failed/);
      await writeFile(join(repo, 'sample.txt'), 'committed change\n');
      assert.equal(await getDiff(repo, 'HEAD'), '', 'a valid empty diff stays empty');
    });
  });

  it('disables configured external diff and textconv commands even for a valid ref', async () => {
    await withRepository(async (repo) => {
      const marker = join(repo, 'helper-ran.txt');
      const helper = join(repo, 'helper.cjs');
      await writeFile(helper, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'unexpected execution');\n`);
      const command = `"${process.execPath.replaceAll('\\', '/')}" "${helper.replaceAll('\\', '/')}"`;
      const git = (...args: string[]) => execFileAsync('git', args, { cwd: repo });
      await git('config', 'color.ui', 'always');
      for (const kind of ['command', 'textconv']) {
        await writeFile(join(repo, '.gitattributes'), 'sample.txt diff=canary\n');
        await git('config', `diff.canary.${kind}`, command);
        // Prove the inert helper really is executable in this Git/platform.
        await git('diff', '--ext-diff', '--textconv', '--no-color', 'HEAD', '--');
        assert.equal(await readFile(marker, 'utf8'), 'unexpected execution');
        await rm(marker);
        assert.equal(parseDiff(await getDiff(repo, 'HEAD')).has('sample.txt'), true);
        await assert.rejects(access(marker), { code: 'ENOENT' });
        await git('config', '--unset', `diff.canary.${kind}`);
      }
      // A global external-diff setting has no attributes requirement.
      await git('config', 'diff.external', command);
      await git('diff', '--ext-diff', '--no-color', 'HEAD', '--');
      assert.equal(await readFile(marker, 'utf8'), 'unexpected execution');
      await rm(marker);
      assert.equal(parseDiff(await getDiff(repo, 'HEAD')).has('sample.txt'), true);
      await assert.rejects(access(marker), { code: 'ENOENT' });
    });
  });
});
