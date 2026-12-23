import { createHash } from 'node:crypto';
import { readFile, readdir, lstat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

const SECRET_PATTERNS = [
  ['private key block', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
  // An all-capitals placeholder such as USER:PASSWORD@ is documentation, not a credential.
  ['database URL with password', /postgres(?:ql)?:\/\/[^\s:/@]+:(?![A-Z_<>{}$.]+@)[^\s@/]{3,}@/],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9]{20,}/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{20,}/],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
];

/** Every entry under the folder: regular files and any symlinks or forbidden paths found. */
export const walk = async (root) => {
  const files = [];
  const symlinks = [];
  const forbidden = [];
  const visit = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = relative(root, full).split(sep).join('/');
      const stats = await lstat(full);
      if (stats.isSymbolicLink()) symlinks.push(rel);
      const anyDepth = ['node_modules', '.git', '.opencode', '.vpp-private'];
      const topLevel = ['data', '.env'];
      const hit =
        anyDepth.some((name) => rel.split('/').includes(name)) ||
        topLevel.some((name) => rel === name || rel.startsWith(name + '/'));
      if (hit) {
        forbidden.push(rel);
        continue;
      }
      if (stats.isDirectory()) await visit(full);
      else if (stats.isFile()) files.push(rel);
    }
  };
  await visit(root);
  return { files: files.sort(), symlinks, forbidden };
};

/** Verify `.vpp/SHA256SUMS.txt` (the export manifest) when present. */
export const verifyChecksums = async (root, files) => {
  let listing;
  try {
    listing = await readFile(join(root, '.vpp', 'SHA256SUMS.txt'), 'utf8');
  } catch {
    return { present: false, mismatches: [], checked: 0 };
  }
  const mismatches = [];
  let checked = 0;
  for (const line of listing.split(/\r?\n/).filter(Boolean)) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (!match) {
      mismatches.push(`malformed line: ${line.slice(0, 80)}`);
      continue;
    }
    const [, expected, path] = match;
    if (!files.includes(path)) {
      mismatches.push(`listed but missing: ${path}`);
      continue;
    }
    const actual = createHash('sha256')
      .update(await readFile(join(root, path)))
      .digest('hex');
    checked += 1;
    if (actual !== expected) mismatches.push(`hash differs: ${path}`);
  }
  return { present: true, mismatches, checked };
};

export const scanSecrets = async (root, files) => {
  const hits = [];
  for (const path of files) {
    if (/\.(png|jpe?g|gif|webp|woff2?|ttf|ico|wasm|tar|gz|zip)$/i.test(path)) continue;
    const text = await readFile(join(root, path), 'utf8').catch(() => '');
    for (const [label, pattern] of SECRET_PATTERNS) {
      if (pattern.test(text)) hits.push(`${label} in ${path}`);
    }
  }
  return hits;
};
