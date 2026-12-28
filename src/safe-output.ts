/** Link-safe report publication for static, potentially hostile checkouts. */
import { lstat, mkdir, mkdtemp, open, readlink, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function isWithinDirectory(root: string, path: string): boolean {
  const suffix = relative(root, path);
  return suffix !== '..' && !suffix.startsWith(`..${sep}`) && !isAbsolute(suffix);
}

/** Resolve operator-owned aliases, rejecting any link encountered inside the
 * checkout. Inspect each link target component before trusting its final path:
 * an external alias can itself point through a repository-owned link. */
export async function resolveReportDirectory(directory: string, repository: string): Promise<string> {
  const absolute = resolve(directory);
  const realRepo = await realpath(repository);
  const root = parse(absolute).root;
  let current = root;
  let pending = absolute.slice(root.length).split(sep);
  while (pending.length) {
    const component = pending.shift()!;
    if (!component || component === '.') continue;
    if (component === '..') {
      current = dirname(current);
      continue;
    }
    const next = join(current, component);
    let info;
    try {
      info = await lstat(next);
    } catch (error) {
      if (!isMissing(error)) throw error;
      // Link targets below are required to exist. A missing component is part
      // of the new report directory and the writer can create its suffix.
      return join(await realpath(current), component, ...pending);
    }
    if (info.isSymbolicLink()) {
      if (isWithinDirectory(realRepo, await realpath(current))) {
        throw new Error(`Unsafe output directory (repository link): ${next}`);
      }
      // Let the filesystem reject cycles and dangling external aliases. Expand
      // the target ourselves to keep repo-owned hops and POSIX '..' visible.
      await realpath(next);
      let target = await readlink(next);
      if (sep === '\\') target = target.replaceAll('/', sep);
      const targetRoot = parse(target).root;
      if (targetRoot) current = resolve(current, targetRoot);
      pending = [...target.slice(targetRoot.length).split(sep), ...pending];
    } else {
      if (!info.isDirectory()) throw new Error(`Unsafe output directory (expected a directory): ${next}`);
      current = next;
    }
  }
  return realpath(current);
}

/**
 * rootDirectory is an operator-selected output root (for repository-owned paths,
 * the repository root). Permit its canonical location, but never follow links in
 * generated descendant directories. These path APIs do not defend against a
 * separate local process concurrently renaming parent directories.
 */
export async function ensureSafeOutputDirectory(directory: string, rootDirectory: string): Promise<string> {
  const root = resolve(rootDirectory);
  const suffix = relative(root, resolve(directory));
  if (!isWithinDirectory(root, resolve(directory))) {
    throw new Error(`Output directory escapes its output root: ${directory}`);
  }
  await mkdir(root, { recursive: true });
  let current = await realpath(root);
  for (const part of suffix.split(sep).filter(Boolean)) {
    current = join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (!isMissing(error)) throw error;
      try {
        await mkdir(current);
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError;
      }
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`Unsafe output directory (expected a directory, not a link): ${current}`);
    }
  }
  return current;
}

/**
 * Replace an ordinary report without truncating an existing linked inode.
 * Existing leaf links are rejected; a link appearing after that check is safely
 * replaced by rename. Never fall back to writing/copying through the destination.
 */
export async function writeSafeOutput(
  filePath: string,
  content: string,
  rootDirectory: string = dirname(resolve(filePath)),
): Promise<void> {
  const parent = await ensureSafeOutputDirectory(dirname(resolve(filePath)), rootDirectory);
  const destination = join(parent, basename(filePath));
  try {
    const info = await lstat(destination);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error(`Unsafe output file (expected a regular file, not a link): ${destination}`);
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }

  // A private sibling directory prevents a repository-supplied temporary entry
  // from being opened and keeps rename on the destination filesystem.
  const temporaryDirectory = await mkdtemp(join(parent, '.aghast-output-'));
  try {
    const temporaryFile = join(temporaryDirectory, 'report');
    const handle = await open(temporaryFile, 'wx', 0o600);
    try {
      await handle.writeFile(content, 'utf8');
    } finally {
      await handle.close();
    }
    await rename(temporaryFile, destination);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}
