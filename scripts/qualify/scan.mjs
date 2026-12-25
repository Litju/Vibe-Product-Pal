import { createHash } from 'node:crypto';
import { readFile, readdir, lstat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

/** The rules of the product's own scanner, packages/domain/src/workspace-tree.ts. A test compares them. */
export const SECRET_PATTERNS = [
  ['private key block', /-----BEGIN (?:[A-Z]{1,20} ){0,4}PRIVATE KEY-----/iu],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9_-]{20,200}/u],
  ['GitHub token', /\bgh[opusr]_[A-Za-z0-9]{20,200}/u],
  ['GitHub token', /\bgithub_pat_[A-Za-z0-9_]{20,200}/u],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,200}/u],
  ['AWS access key', /\bAKIA[0-9A-Z]{16}\b/u],
];
/** The host follows the last `@`, so an address inside the password cannot pass for it. */
export const POSTGRES_WITH_PASSWORD =
  /postgres(?:ql)?:\/\/[^:\s/@'"`]{1,200}:[^\s/'"`]{1,200}@(\[[^\]]{1,60}\]|[^/\s'"`:?@]{1,255})/giu;
/** A password for a database on the reader's own computer is an example, not a credential. */
export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** The kinds of credential a text appears to contain. */
export const secretsIn = (text) => [
  ...new Set([
    ...SECRET_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([label]) => label),
    ...[...text.matchAll(POSTGRES_WITH_PASSWORD)]
      .filter(([, host]) => !LOCAL_HOSTS.has(host.toLowerCase()))
      .map(() => 'database URL with password'),
  ]),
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
      else if (!stats.isSymbolicLink()) forbidden.push(rel);
    }
  };
  await visit(root);
  return { files: files.sort(), symlinks, forbidden };
};

const SUMS = '.vpp/SHA256SUMS.txt';
const MANIFEST = '.vpp/manifest.json';
/** The metadata a complete export carries, and the only names allowed under `.vpp/`. */
const METADATA = [
  '.vpp/brainstorm.json',
  '.vpp/design.json',
  MANIFEST,
  '.vpp/product.json',
  '.vpp/provenance.json',
  SUMS,
  '.vpp/system.json',
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const byCodeUnit = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

/** A path as an export writes it: relative, forward slashes, no dot segments, NFC. */
const isCanonicalPath = (path) =>
  typeof path === 'string' &&
  path !== '' &&
  path === path.normalize('NFC') &&
  !/[\\\u0000-\u001f:]/.test(path) &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/**
 * Why these bytes cannot be source text. The fingerprint is made of text and separated by NUL, so
 * bytes that decode to the same text, or bring a separator, would make two trees look like one.
 */
const textProblem = (bytes) => {
  if (bytes.includes(0)) return 'contains a NUL byte';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return null;
  } catch {
    return 'is not valid UTF-8';
  }
};

/** The fingerprint the product gives a source tree: every path with its exact text. */
const fingerprintOf = (source) =>
  `sha256:${sha256(
    source
      .map(([path, bytes]) => `${path}\0${bytes.toString('utf8')}`)
      .sort()
      .join('\n'),
  )}`;

/** Paths in one list and not in the other, and paths a list repeats, ignoring case. */
const listProblems = (label, listed, expected) => {
  const problems = [];
  const seen = new Set();
  for (const path of listed) {
    if (!isCanonicalPath(path)) problems.push(`${label}: path is not canonical: ${String(path)}`);
    const key = String(path).toLowerCase();
    if (seen.has(key)) problems.push(`${label}: listed twice: ${path}`);
    seen.add(key);
  }
  const names = new Set(listed);
  const wanted = new Set(expected);
  for (const path of wanted) if (!names.has(path)) problems.push(`${label}: not listed: ${path}`);
  for (const path of names)
    if (!wanted.has(path)) problems.push(`${label}: listed but not in the folder: ${path}`);
  return problems;
};

/**
 * Whether the folder is exactly the export its own metadata describes. The checksum list and the
 * manifest must each cover the whole inventory, once, and agree with the bytes, the provenance and
 * the accepted source. A missing or empty list is a failure, not something with no mismatch.
 *
 * A clean-source export carries no metadata, so it can only be accepted against a source
 * fingerprint the caller already knows.
 */
export const verifyExport = async (root, files, { expectedSource = null } = {}) => {
  const problems = [];
  const bytes = new Map();
  for (const path of files) {
    bytes.set(path, await readFile(join(root, path)));
    const problem = textProblem(bytes.get(path));
    if (problem !== null) problems.push(`source text: ${path} ${problem}`);
  }
  const metadata = files.filter((path) => path.startsWith('.vpp/'));
  const source = [...bytes].filter(([path]) => !path.startsWith('.vpp/'));
  const sourceFingerprint = fingerprintOf(source);
  const done = (extra = {}) => ({ problems, checked: files.length, sourceFingerprint, ...extra });
  if (expectedSource !== null && expectedSource !== sourceFingerprint)
    problems.push(`the source is ${sourceFingerprint}, not ${expectedSource}`);
  if (metadata.length === 0) {
    if (expectedSource === null)
      problems.push('there is no .vpp manifest and no expected source fingerprint was given');
    return done();
  }
  for (const path of METADATA) if (!bytes.has(path)) problems.push(`metadata is missing: ${path}`);
  for (const path of metadata)
    if (!METADATA.includes(path)) problems.push(`unknown metadata: ${path}`);
  if (problems.length > 0) return done();

  const listed = [];
  const text = bytes.get(SUMS).toString('utf8');
  if (!text.endsWith('\n')) problems.push('checksums: the last line is not finished');
  for (const line of text.replace(/\n$/, '').split('\n')) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (match === null) {
      problems.push(`checksums: malformed line: ${JSON.stringify(line.slice(0, 80))}`);
      continue;
    }
    listed.push(match[2]);
    const actual = bytes.get(match[2]);
    if (actual !== undefined && sha256(actual) !== match[1])
      problems.push(`checksums: hash differs: ${match[2]}`);
  }
  problems.push(
    ...listProblems(
      'checksums',
      listed,
      files.filter((path) => path !== SUMS),
    ),
  );

  const json = (path) => {
    try {
      const value = JSON.parse(bytes.get(path).toString('utf8'));
      if (isRecord(value)) return value;
    } catch {
      // Reported below, as one problem.
    }
    problems.push(`metadata cannot be read: ${path}`);
    return null;
  };
  const manifest = json(MANIFEST);
  const provenance = json('.vpp/provenance.json');
  const product = json('.vpp/product.json');
  if (manifest === null || provenance === null || product === null) return done();

  if (manifest.format !== 'vpp-export-manifest.v2')
    problems.push(`manifest: unsupported format ${JSON.stringify(manifest.format)}`);
  if (manifest.materializationProfile !== 'complete-project')
    problems.push('manifest: it does not describe a complete project');
  const entries = Array.isArray(manifest.files) ? manifest.files : [];
  problems.push(
    ...listProblems(
      'manifest',
      entries.map((entry) => entry?.path),
      files.filter((path) => path !== SUMS && path !== MANIFEST),
    ),
  );
  for (const entry of entries) {
    const actual = bytes.get(entry?.path);
    if (actual === undefined) continue;
    if (entry.sha256 !== sha256(actual)) problems.push(`manifest: hash differs: ${entry.path}`);
    if (entry.bytes !== actual.length) problems.push(`manifest: size differs: ${entry.path}`);
  }
  for (const [name, value] of [
    ['manifest', manifest.sourceFingerprint],
    ['provenance', provenance.sourceFingerprint],
  ])
    if (value !== sourceFingerprint)
      problems.push(`${name}: the source fingerprint is not that of the files`);
  if (!bytes.has(manifest.entrypoint))
    problems.push('manifest: the entrypoint is not in the export');
  if (provenance.format !== 'vpp-provenance.v2')
    problems.push(`provenance: unsupported format ${JSON.stringify(provenance.format)}`);
  const snapshots = manifest.acceptedSnapshots;
  if (
    !isRecord(snapshots) ||
    ['brainstorm', 'system', 'design', 'product'].some((key) => !snapshots[key])
  )
    problems.push('manifest: an accepted snapshot is missing');
  if (
    typeof manifest.projectId !== 'string' ||
    manifest.projectId !== provenance.projectId ||
    manifest.projectId !== product.projectId
  )
    problems.push('the metadata names more than one project');
  if (!sameJson(snapshots, provenance.acceptedSnapshots))
    problems.push('manifest and provenance name different accepted snapshots');

  // The accepted Product is what was approved, so the files must be its source, byte for byte.
  const accepted = new Map(
    (Array.isArray(product.source?.files) ? product.source.files : []).map((file) => [
      file?.path,
      file?.content,
    ]),
  );
  problems.push(
    ...listProblems(
      'accepted source',
      [...accepted.keys()],
      source.map(([path]) => path),
    ),
  );
  for (const [path, actual] of source)
    if (accepted.has(path) && !actual.equals(Buffer.from(String(accepted.get(path)), 'utf8')))
      problems.push(`accepted source: content differs: ${path}`);
  if (product.source?.revision !== provenance.sourceRevision)
    problems.push('provenance: the source revision is not the accepted one');
  let scripts;
  try {
    ({ scripts } = JSON.parse(bytes.get('package.json').toString('utf8')));
  } catch {
    problems.push('package.json cannot be read');
  }
  const pairs = (value) =>
    isRecord(value) ? Object.entries(value).sort(([a], [b]) => byCodeUnit(a, b)) : value;
  if (scripts !== undefined && !sameJson(pairs(scripts), pairs(manifest.scripts)))
    problems.push('manifest: the scripts are not those of package.json');
  return done({ product, manifest, design: json('.vpp/design.json') });
};

/**
 * Writes the metadata a folder would have if its present source had been exported. Only the
 * mutation controls use it: without it the integrity check would reject every planted defect
 * and take the credit from the checks that see the defect itself.
 */
export const resealExport = async (root) => {
  const { files } = await walk(root);
  if (!files.includes(MANIFEST)) return;
  const read = async (path) => JSON.parse(await readFile(join(root, path), 'utf8'));
  const write = (path, value) => writeFile(join(root, path), JSON.stringify(value));
  const paths = files.filter((path) => !path.startsWith('.vpp/'));
  const source = [];
  for (const path of paths) source.push([path, await readFile(join(root, path))]);
  const product = await read('.vpp/product.json');
  const known = new Map(product.source.files.map((file) => [file.path, file]));
  product.source.files = source.map(([path, content]) => ({
    ...(known.get(path) ?? { path, language: 'text', origin: 'materialized' }),
    content: content.toString('utf8'),
  }));
  await write('.vpp/product.json', product);
  const sourceFingerprint = fingerprintOf(source);
  await write('.vpp/provenance.json', {
    ...(await read('.vpp/provenance.json')),
    sourceFingerprint,
  });
  const described = files.filter((path) => path !== SUMS && path !== MANIFEST);
  const entries = [];
  for (const path of described) {
    const content = await readFile(join(root, path));
    entries.push({ path, sha256: sha256(content), bytes: content.length });
  }
  await write(MANIFEST, {
    ...(await read(MANIFEST)),
    sourceFingerprint,
    scripts: JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts,
    files: entries,
  });
  const lines = [];
  for (const path of files.filter((path) => path !== SUMS))
    lines.push(`${sha256(await readFile(join(root, path)))}  ${path}\n`);
  await writeFile(join(root, SUMS), lines.join(''));
};

export const scanSecrets = async (root, files) => {
  const hits = [];
  for (const path of files) {
    if (/\.(png|jpe?g|gif|webp|woff2?|ttf|ico|wasm|tar|gz|zip)$/i.test(path)) continue;
    const text = await readFile(join(root, path), 'utf8').catch(() => '');
    for (const label of secretsIn(text)) hits.push(`${label} in ${path}`);
  }
  return hits;
};
