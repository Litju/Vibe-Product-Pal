import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, test } from 'node:test';
import { justbash } from 'eve/sandbox/just-bash';
import {
  attachmentRootFrom,
  conversationFolder,
  pruneAttachments,
  withAttachmentStore,
} from './attachment-store.ts';

const made = [];
afterEach(async () => {
  for (const path of made.splice(0)) await rm(path, { recursive: true, force: true });
});
const folder = async (name) => {
  const path = await mkdtemp(join(tmpdir(), `vpp-attachments-${name}-`));
  made.push(path);
  return path;
};
const NOW = Date.UTC(2026, 11, 23);
const HOUR = 3_600_000;
const put = async (root, conversation, name, bytes, ageHours) => {
  const directory = join(conversationFolder(root, conversation), 'fs/workspace/attachments', name);
  await mkdir(directory, { recursive: true });
  const path = join(directory, `${name}.png`);
  await writeFile(path, Buffer.alloc(bytes));
  const at = new Date(NOW - ageHours * HOUR);
  await utimes(path, at, at);
  return path;
};
const limits = { maxFiles: 3, maxBytes: 100, maxAgeMs: 48 * HOUR };

test('a screenshot is written to the data folder, never to the application folder', async () => {
  const [application, root] = [await folder('app'), await folder('data')];
  const backend = justbash({ autoInstall: false });
  const create = withAttachmentStore(
    (input) => backend.create({ ...input, templateKey: null }),
    root,
  );
  const input = {
    sessionKey: '../../a conversation',
    templateKey: null,
    // What a conversation begun by 1.1.0 remembers.
    existingMetadata: { rootPath: join(application, '.eve', 'old') },
    runtimeContext: { appRoot: application },
  };
  const handle = await create(input);
  const path = '/workspace/attachments/abc/file.png';
  await handle.session.writeBinaryFile({ path, content: Buffer.from('pixels') });
  const stored = join(conversationFolder(root, input.sessionKey), 'fs', ...path.split('/'));
  assert.ok(existsSync(stored));
  assert.ok(stored.startsWith(root + sep));
  assert.deepEqual(await readdir(application), []);
  // The next step of the same conversation still finds it.
  const again = await create(input);
  assert.equal(String(await again.session.readBinaryFile({ path })), 'pixels');
  await handle.shutdown();
  await again.shutdown();
});

test('old screenshots go first by age, then by count and by size', async () => {
  const root = await folder('limits');
  const expired = await put(root, 'one', 'expired', 1, 49);
  const kept = [await put(root, 'one', 'a', 10, 1), await put(root, 'two', 'b', 10, 2)];
  const large = await put(root, 'two', 'large', 90, 3);
  const third = await put(root, 'two', 'c', 10, 4);
  const fourth = await put(root, 'one', 'd', 10, 5);
  assert.deepEqual(await pruneAttachments(root, { now: NOW, limits }), {
    removed: 3,
    kept: 3,
    bytes: 30,
  });
  for (const path of [...kept, third]) assert.ok(existsSync(path));
  for (const path of [expired, large, fourth]) assert.ok(!existsSync(path));
});

test('only its own folders are touched, and links are not followed', async () => {
  const [root, outside] = [await folder('own'), await folder('outside')];
  await writeFile(join(outside, 'keep.txt'), 'mine');
  await mkdir(join(root, 'notes'), { recursive: true });
  await writeFile(join(root, 'notes', 'keep.txt'), 'mine');
  const old = await put(root, 'one', 'old', 1, 999);
  await symlink(outside, join(old, '..', '..', 'link'), 'junction');
  await pruneAttachments(root, { now: Date.now() + 2 * HOUR, limits });
  assert.ok(existsSync(join(outside, 'keep.txt')));
  assert.ok(existsSync(join(root, 'notes', 'keep.txt')));
  assert.ok(!existsSync(conversationFolder(root, 'one')));
});

test('a store that does not exist yet, and a relative or missing setting, are harmless', async () => {
  assert.equal((await pruneAttachments(join(await folder('none'), 'absent'))).kept, 0);
  assert.equal(attachmentRootFrom({}), null);
  assert.equal(attachmentRootFrom({ VPP_ATTACHMENT_ROOT: 'relative/path' }), null);
});
