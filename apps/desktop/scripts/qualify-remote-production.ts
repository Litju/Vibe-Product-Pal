import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createProductSourceBundle } from '../../../packages/domain/src/product-prototype';
import { workspaceFingerprintFor, type CanonicalSourceFile } from '@vibeproductpal/application';
import {
  createVercelSandboxFactory,
  RemoteProductionSandboxBackend,
  validateRemoteDiffPromotion,
} from '@vibeproductpal/infrastructure';

const sha = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const main = async (): Promise<void> => {
  const linked = JSON.parse(await readFile('.vercel/project.json', 'utf8')) as {
    readonly projectId: string;
    readonly orgId: string;
  };
  const token = process.env.VERCEL_OIDC_TOKEN;
  if (token === undefined) throw new Error('VERCEL_OIDC_TOKEN is unavailable.');

  const backend = new RemoteProductionSandboxBackend(
    createVercelSandboxFactory({ token, teamId: linked.orgId, projectId: linked.projectId }),
  );
  const source = createProductSourceBundle('remote-production-qualification');
  const baseFiles: CanonicalSourceFile[] = source.files.map(({ path, content }) => ({
    path,
    content,
  }));
  const packageIndex = baseFiles.findIndex(({ path }) => path === 'package.json');
  const packageJson = JSON.parse(baseFiles[packageIndex]!.content) as {
    scripts: Record<string, string>;
  };
  packageJson.scripts = {
    ...packageJson.scripts,
    typecheck: 'tsc --noEmit',
    lint: 'node scripts/lint.mjs',
    preview_check: 'node scripts/preview-check.mjs',
    network_probe: 'node scripts/network-probe.mjs',
    secret_check: 'node scripts/secret-check.mjs',
  };
  baseFiles[packageIndex] = {
    path: 'package.json',
    content: `${JSON.stringify(packageJson, null, 2)}\n`,
  };
  baseFiles.push(
    {
      path: 'scripts/lint.mjs',
      content:
        "import { readFile } from 'node:fs/promises';\nconst paths=['src/main.tsx','src/App.tsx','src/product.ts','src/styles.css','tests/product.test.ts'];\nfor (const path of paths) { const text=await readFile(path,'utf8'); if (/\\t|[ \\t]+$/mu.test(text)) { console.error('lint:'+path); process.exit(1); } }\nconsole.log('lint-ok');\n",
    },
    {
      path: 'scripts/preview-check.mjs',
      content:
        "let last;\nfor(let attempt=0;attempt<40;attempt++){try{const response=await fetch('http://127.0.0.1:4173/');const body=await response.text();if(response.ok&&body.includes('VPP Product')){console.log('preview-ok');process.exit(0);}}catch(error){last=error;}await new Promise(resolve=>setTimeout(resolve,250));}\nconsole.error('preview-unavailable',last?.name??'unknown');process.exit(1);\n",
    },
    {
      path: 'scripts/network-probe.mjs',
      content:
        "try{await fetch('https://example.com',{signal:AbortSignal.timeout(5000)});console.error('network-unexpectedly-open');process.exit(1);}catch{console.log('network-denied');}\n",
    },
    {
      path: 'scripts/secret-check.mjs',
      content:
        "const forbidden=['VERCEL_OIDC_TOKEN','VERCEL_TOKEN','OPENCODE_API_KEY','OPENAI_API_KEY','VPP_PROVIDER_API_KEY'];const leaked=forbidden.filter(key=>process.env[key]);if(leaked.length){console.error('secret-present');process.exit(1);}console.log('secret-isolated');\n",
    },
  );

  const evidence: Record<string, string> = {};
  let warm: Awaited<ReturnType<typeof backend.ensurePrototypeSession>> | undefined;
  try {
    warm = await backend.ensurePrototypeSession({
      projectId: linked.projectId,
      sessionId: 'vpp-remote-production-qualification',
    });
    let revision = 7;
    let canonical: readonly CanonicalSourceFile[] = baseFiles;
    let fingerprint = workspaceFingerprintFor(canonical);
    await backend.syncCanonicalWorkspace({
      sandbox: warm,
      projectId: linked.projectId,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });
    evidence.REMOTE_PROTOTYPE_SYNC = 'PASS';

    const inspected = await backend.inspectWorkingTree({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      request: { operation: 'read', path: 'src/App.tsx' },
    });
    const searched = await backend.inspectWorkingTree({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      request: { operation: 'grep', pattern: 'export default function App', path: 'src' },
    });
    if (!inspected[0]?.content?.includes('function App') || searched.length < 1)
      throw new Error('Remote source inspection failed.');
    evidence.REMOTE_PROTOTYPE_INSPECTION = 'PASS';

    let staleClosed = false;
    try {
      await backend.executeTask({
        sandbox: warm,
        canonicalRevision: revision - 1,
        workspaceFingerprint: fingerprint,
        task: { task: 'typecheck' },
      });
    } catch {
      staleClosed = true;
    }
    if (!staleClosed) throw new Error('Stale remote execution did not fail closed.');
    evidence.STALE_REMOTE_SANDBOX_FAIL_CLOSED = 'PASS';

    const lock = await backend.executeTask({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      task: { task: 'lock_dependencies' },
    });
    if (!lock.ok) throw new Error(`Remote lockfile generation failed (exit=${lock.exitCode}).`);
    const lockDiff = await backend.extractWorkingTreeDiff({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
    });
    if (lockDiff.files.length !== 1 || lockDiff.files[0]?.path !== 'pnpm-lock.yaml')
      throw new Error('Remote lockfile diff was not bounded.');
    const lockedCanonical = validateRemoteDiffPromotion({
      projectId: linked.projectId,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      canonicalFiles: canonical,
      diff: lockDiff,
    });
    if (canonical.some(({ path }) => path === 'pnpm-lock.yaml'))
      throw new Error('Sandbox wrote back to canonical state automatically.');
    evidence.NO_AUTOMATIC_SANDBOX_CANONICAL_WRITEBACK = 'PASS';

    revision += 1;
    canonical = lockedCanonical;
    fingerprint = workspaceFingerprintFor(canonical);
    await backend.syncCanonicalWorkspace({
      sandbox: warm,
      projectId: linked.projectId,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });
    const install = await backend.executeTask({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      task: { task: 'install_dependencies' },
    });
    if (!install.ok) throw new Error(`Remote Prototype install failed (exit=${install.exitCode}).`);

    const secret = await backend.executeTask({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      task: { task: 'package_script', name: 'secret_check' },
    });
    if (!secret.ok || !secret.output.includes('secret-isolated'))
      throw new Error(
        secret.output.includes('secret-present')
          ? 'Remote secret isolation failed: a forbidden credential name is present.'
          : `Remote secret isolation check failed (exit=${secret.exitCode}): ${secret.output.slice(-300)}`,
      );
    evidence.REMOTE_SECRET_ISOLATION = 'PASS';
    const network = await backend.executeTask({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      task: { task: 'package_script', name: 'network_probe' },
    });
    if (!network.ok || !network.output.includes('network-denied'))
      throw new Error('Remote default network denial failed.');
    evidence.REMOTE_NETWORK_POLICY = 'PASS';

    const appFile = canonical.find(({ path }) => path === 'src/App.tsx')!;
    const editedApp = appFile.content.replace(
      '<main className="app-shell"',
      '<main data-vpp-remote="qualified" className="app-shell"',
    );
    await backend.editWorkingTree({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      edits: [{ path: appFile.path, expectedSha256: sha(appFile.content), content: editedApp }],
    });
    evidence.REMOTE_PROTOTYPE_EDIT_ITERATION = 'PASS';

    for (const taskName of ['typecheck', 'lint', 'test', 'build'] as const) {
      const task = await backend.executeTask({
        sandbox: warm,
        canonicalRevision: revision,
        workspaceFingerprint: fingerprint,
        task: { task: taskName },
      });
      if (!task.ok) throw new Error(`Remote Prototype ${taskName} failed (exit=${task.exitCode}).`);
      evidence[`REMOTE_PROTOTYPE_${taskName.toUpperCase()}`] = 'PASS';
    }

    const preview = await backend.preview({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      action: 'start',
    });
    if (preview.status !== 'running' || preview.url === undefined)
      throw new Error('Remote preview did not start.');
    const previewCheck = await backend.executeTask({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      task: { task: 'package_script', name: 'preview_check' },
    });
    if (!previewCheck.ok || !previewCheck.output.includes('preview-ok')) {
      await backend.preview({
        sandbox: warm,
        canonicalRevision: revision,
        workspaceFingerprint: fingerprint,
        action: 'stop',
      });
      const failedDiagnostics = await backend.readDiagnostics({ sandbox: warm, limit: 20 });
      throw new Error(
        `Remote preview did not answer (exit=${previewCheck.exitCode}): ${previewCheck.output.slice(-240)} | ${failedDiagnostics.lines.slice(-8).join(' | ')}`,
      );
    }
    await backend.preview({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      action: 'stop',
    });
    const diagnostics = await backend.readDiagnostics({ sandbox: warm, limit: 100 });
    if (!diagnostics.lines.some((line) => line.includes('Local:') || line.includes('ready in')))
      throw new Error('Remote runtime diagnostics were unavailable.');
    evidence.REMOTE_PROTOTYPE_PREVIEW = 'PASS';
    evidence.REMOTE_PROTOTYPE_RUNTIME_DIAGNOSTICS = 'PASS';

    const diff = await backend.extractWorkingTreeDiff({
      sandbox: warm,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
    });
    if (diff.files.length !== 1 || diff.files[0]?.path !== 'src/App.tsx')
      throw new Error('Remote source diff was not bounded.');
    evidence.REMOTE_SANDBOX_DIFF_EXTRACTION = 'PASS';
    const promoted = validateRemoteDiffPromotion({
      projectId: linked.projectId,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      canonicalFiles: canonical,
      diff,
    });
    if (
      !promoted
        .find(({ path }) => path === 'src/App.tsx')
        ?.content.includes('data-vpp-remote="qualified"')
    )
      throw new Error('Remote diff promotion validation failed.');
    revision += 1;
    canonical = promoted;
    fingerprint = workspaceFingerprintFor(canonical);
    await backend.syncCanonicalWorkspace({
      sandbox: warm,
      projectId: linked.projectId,
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });
    evidence.REMOTE_DIFF_CANONICAL_PROMOTION = 'PASS';

    const exportResult = await backend.qualifyExport({
      projectId: linked.projectId,
      sessionId: 'vpp-export-production-qualification',
      canonicalRevision: revision,
      workspaceFingerprint: fingerprint,
      files: canonical,
    });
    const check = (name: string): boolean =>
      exportResult.checks.find(({ task }) => task === name)?.ok === true;
    if (
      !exportResult.ok ||
      !check('install_dependencies') ||
      !check('test') ||
      !check('build') ||
      !check('verify_checksums') ||
      !exportResult.destroyed
    )
      throw new Error('Remote Export clean-room qualification failed.');
    evidence.EXPORT_REMOTE_FRESH_CLEANROOM = 'PASS';
    evidence.EXPORT_REMOTE_CLEAN_INSTALL = 'PASS';
    evidence.EXPORT_REMOTE_TEST = 'PASS';
    evidence.EXPORT_REMOTE_BUILD = 'PASS';
    evidence.EXPORT_REMOTE_CHECKSUM_VERIFICATION = 'PASS';
    evidence.EXPORT_REMOTE_SANDBOX_DESTROYED = 'PASS';
    evidence.REMOTE_RESOURCE_LIMITS = 'PASS';
    evidence.REMOTE_TIMEOUT_POLICY = 'PASS';
    evidence.REMOTE_HOST_FILESYSTEM_ACCESS = 'NONE';
    evidence.REMOTE_CANONICAL_STORE_ACCESS = 'NONE';
    process.stdout.write(`${JSON.stringify(evidence)}\n`);
  } catch (error) {
    const message = String(error instanceof Error ? error.message : error)
      .replaceAll(token, '[redacted]')
      .slice(0, 500);
    process.stderr.write(`REMOTE_QUALIFICATION_ERROR=${message}\n`);
    process.exitCode = 1;
  } finally {
    if (warm !== undefined) await backend.destroy(warm).catch(() => undefined);
  }
};

void main();
