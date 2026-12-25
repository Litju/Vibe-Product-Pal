import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  composeSystemArchitecture,
  createDesignSceneArtifact,
  createFullstackProductArtifact,
  createSystemGraphArtifact,
  createSystemPayloadFromBrainstorm,
  dataModelFromSystemPayload,
  deriveImplementationSpec,
  type JsonValue,
  type SystemArchitectureDraft,
  validateWorkspaceTree,
} from '@vibeproductpal/domain';
import { ExportService } from '../src';

/**
 * Every application of scripts/lifecycle, taken to a complete export without a server or a model.
 * VPP_WRITE_LIFECYCLE_APPS names a folder to write them and their plans to, for the qualifier.
 */
const target = process.env.VPP_WRITE_LIFECYCLE_APPS;

const exported = (name: string) => {
  const app = JSON.parse(
    readFileSync(new URL(`../../../scripts/lifecycle/${name}.json`, import.meta.url), 'utf8'),
  ) as { id: string; brief: [string, string][]; architecture: SystemArchitectureDraft };
  const ids = { brainstorm: 'b-1', system: 's-1', design: 'd-1', product: 'p-1' };
  const accepted = app.brief.map(([id, value]) => ({ id, value }));
  // The brief as System reads it, and the same decisions as the export stores them.
  const brief = {
    decisions: accepted.map((line) => ({
      ...line,
      label: line.id,
      status: 'Confirmed',
      lineage: [],
    })),
    directions: [],
    unresolvedItems: [],
    contradictions: [],
  };
  const brainstorm = {
    ...brief,
    projectId: app.id,
    decisions: accepted.map((line, index) => ({
      ...line,
      category: line.id,
      title: line.id,
      status: 'confirmed',
      rationale: '',
      priority: index + 1,
    })),
    alternatives: [],
    notes: [],
  };
  const system = createSystemPayloadFromBrainstorm(app.id, {
    id: ids.brainstorm,
    projectId: app.id,
    arena: 'Brainstorm',
    version: 1,
    sourceWorkingRevision: 1,
    acceptedAt: '2026-12-23T00:00:00.000Z',
    origin: 'user-manual',
    dependencySnapshotIds: [],
    payload: brief,
  });
  if (!system.ok) throw new Error(system.error.message);
  const composed = composeSystemArchitecture(system.value, app.architecture, app.id);
  if (!composed.ok) throw new Error(composed.error.message);
  const dataModel = dataModelFromSystemPayload(composed.value)!;
  const design = createDesignSceneArtifact(app.id, ids.system, {
    productName: app.brief[0]![1],
    dataModel,
  });
  const spec = deriveImplementationSpec({
    projectId: app.id,
    brainstormSnapshotId: ids.brainstorm,
    systemSnapshotId: ids.system,
    designSnapshotId: ids.design,
    system: composed.value,
    design,
  });
  const payloads = {
    brainstorm,
    // The export keeps System as its component graph; the plan itself travels in the Product.
    system: createSystemGraphArtifact(app.id, ids.brainstorm),
    design,
    product: createFullstackProductArtifact(spec, design),
  };
  const result = new ExportService().create(
    app.id,
    (['brainstorm', 'system', 'design', 'product'] as const).map((arena) => ({
      id: ids[arena],
      projectId: app.id,
      arena,
      payload: payloads[arena] as unknown as JsonValue,
      sourceRevision: 1,
    })),
  );
  if (!result.ok) throw new Error(result.error.message);
  return { spec, files: result.data.files };
};

describe('the lifecycle applications', () => {
  it.each(['roomly', 'moveplan', 'claimwell', 'lendwell'])(
    'exports %s as a complete repository',
    (name) => {
      const { spec, files } = exported(name);
      const paths = files.map(({ path }) => path);
      expect(paths).toEqual(expect.arrayContaining(['server/index.ts', '.vpp/SHA256SUMS.txt']));
      // Only an application whose plan asks for accounts gets them.
      expect(paths.some((path) => path.startsWith('src/auth/'))).toBe(name === 'claimwell');
      expect(spec.gaps.filter(({ id }) => id.endsWith('-access-control'))).toEqual([]);
      if (target === undefined) return;
      for (const { path, content } of files) {
        const file = join(target, name, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content, 'utf8');
      }
      writeFileSync(join(target, `${name}-spec.json`), JSON.stringify(spec), 'utf8');
    },
  );

  it.each(['roomly', 'claimwell'])(
    'exports %s with a plan fingerprint the qualifier works out by itself',
    async (name) => {
      const { spec, files } = exported(name);
      const { specFingerprintOf } = (await import(
        new URL('../../../scripts/qualify/spec.mjs', import.meta.url).href
      )) as { specFingerprintOf: (plan: unknown, design: unknown) => string };
      const design = files.find(({ path }) => path === '.vpp/design.json')!.content;
      expect(specFingerprintOf(spec, JSON.parse(design))).toBe(spec.specFingerprint);
    },
  );

  it('is held to the same rules for credentials by the product and by the qualifier', async () => {
    const { secretsIn } = (await import(
      new URL('../../../scripts/qualify/scan.mjs', import.meta.url).href
    )) as { secretsIn: (text: string) => string[] };
    const word = 'a1B2c3D4e5F6g7H8i9J0k1';
    const samples = [
      ...['sk-', 'sk-proj-', 'sk-ant-api03-', 'ghp_', 'github_pat_', 'xoxb-', 'glpat-'].map(
        (prefix) => prefix + word,
      ),
      'sk-short',
      'AKIAABCDEFGHIJKLMNOP',
      '-----BEGIN EC PRIVATE KEY-----',
      '-----begin rsa private key-----',
      ...[
        'localhost:5432',
        '127.0.0.1',
        '[::1]:5432',
        'db.example.com',
        'x@localhost.evil.com',
      ].map((host) => `postgres://postgres:postgres@${host}/app`),
      'postgres://USER:PASSWORD@HOST:5432/app',
      'postgresql://localhost/app',
    ];
    for (const content of samples) {
      const accepted = validateWorkspaceTree([{ path: 'README.md', content }]).ok;
      expect(secretsIn(content).length === 0, content).toBe(accepted);
    }
  });
});
