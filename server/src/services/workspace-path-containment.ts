import { realpathSync } from "node:fs";
import path from "node:path";

function isInside(folder: string, candidate: string): boolean {
  const relative = path.relative(folder, candidate);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function realPath(value: string): string {
  try {
    return realpathSync.native(value);
  } catch {
    return path.resolve(value);
  }
}

/**
 * True when `candidate` is `folder` or lies inside it, as written or once links
 * are followed. path.relative ignores case on Windows, where one folder can be
 * written `d:\work` and `D:\Work`.
 */
export function folderContainsPath(folder: string, candidate: string): boolean {
  return isInside(path.resolve(folder), path.resolve(candidate)) || isInside(realPath(folder), realPath(candidate));
}
