/** Files referenced by external check definitions stay within their asset package. */
import { lstat, realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, dirname, sep } from 'node:path';

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export async function resolveCheckAsset(
  root: string, folder: string, value: string, field: string,
): Promise<string> {
  const rootPath = resolve(root);
  const candidate = resolve(folder, value);
  const realRoot = await realpath(rootPath);
  if (!isInside(rootPath, candidate) && !isInside(realRoot, candidate)) {
    throw new Error(`${field} resolves outside the check asset root "${rootPath}"`);
  }
  // Missing files retain the existing validation/error path. Check their nearest
  // existing ancestor as well, so a dangling filename under a linked parent
  // cannot bypass package containment.
  let ancestor = candidate;
  for (;;) {
    try {
      const realAncestor = await realpath(ancestor);
      if (!isInside(realRoot, realAncestor)) {
        throw new Error(`${field} resolves outside the check asset root "${realRoot}"`);
      }
      return resolve(realAncestor, relative(ancestor, candidate));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      try {
        if ((await lstat(ancestor)).isSymbolicLink()) {
          throw new Error(`${field} references a dangling link: ${ancestor}`, { cause: err });
        }
      } catch (linkError) {
        if ((linkError as NodeJS.ErrnoException).code !== 'ENOENT') throw linkError;
      }
      const parent = dirname(ancestor);
      if (parent === ancestor) throw err;
      ancestor = parent;
    }
  }
}
