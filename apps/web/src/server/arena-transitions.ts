import type { CanonicalProjectRecord } from '@vibeproductpal/application';
import {
  acceptArenaSnapshot,
  advanceArena,
  type Arena,
  type JsonValue,
} from '@vibeproductpal/domain';
import { isRecord } from './api-helpers';
import { BRAINSTORM_CATEGORY_IDS } from './project-bootstrap';
import {
  canonicalProjectService,
  projectFingerprintFor,
  semanticApplicationService,
} from './services';

export const commitArenaProject = (
  prior: CanonicalProjectRecord,
  project: CanonicalProjectRecord['project'],
  history: readonly JsonValue[],
) =>
  canonicalProjectService.commit({
    projectId: prior.project.projectId,
    project,
    artifacts: prior.artifacts,
    history,
    baseRevision: prior.project.revision,
    baseFingerprint: projectFingerprintFor(prior),
    expectedRevision: project.revision,
  });

export const checkpointArena = async (
  record: CanonicalProjectRecord,
  arena: Arena,
  expectedWorkingRevision: number,
  target: Arena | null,
  initializeTarget = false,
) => {
  const prior = record.project;
  const now = new Date().toISOString();
  const reject = (code: string, message: string) => ({
    ok: false as const,
    error: { code, message },
  });
  if (target !== null && arena === 'Brainstorm') {
    const payload = prior.arenas.Brainstorm.workingState?.payload;
    const decisions =
      isRecord(payload) && Array.isArray(payload.decisions) ? payload.decisions : [];
    const confirmed = BRAINSTORM_CATEGORY_IDS.every((id) =>
      decisions.some(
        (decision) =>
          isRecord(decision) &&
          decision.id === id &&
          typeof decision.value === 'string' &&
          decision.value.trim() !== '' &&
          typeof decision.status === 'string' &&
          decision.status.toLowerCase() === 'confirmed',
      ),
    );
    if (!confirmed)
      return reject(
        'INCOMPLETE_PRODUCT_BRIEF',
        'Finish and confirm all eight Product Brief lines before starting Structure.',
      );
  }

  const accepted = acceptArenaSnapshot(
    prior,
    prior.projectId,
    arena,
    expectedWorkingRevision,
    `web-${arena.toLowerCase()}-${prior.revision + 1}`,
    now,
  );
  if (!accepted.ok) return accepted;
  let project = accepted.value.project;
  const history: JsonValue[] = [...record.history];
  if (accepted.value.changed)
    history.push({
      type: 'arena-checkpoint',
      arena,
      snapshotId: accepted.value.snapshot.id,
      at: now,
    });
  if (target !== null) {
    const advanced = advanceArena(
      project,
      prior.projectId,
      arena,
      target,
      accepted.value.snapshot.id,
      now,
    );
    if (!advanced.ok) return advanced;
    project = advanced.value.project;
    if (
      initializeTarget &&
      (target === 'System' || target === 'Design' || target === 'Product') &&
      project.arenas[target].workingState === null
    ) {
      const started = semanticApplicationService.prepareArenaStart(project, target, now);
      if (!started.ok) return started;
      project = started.project;
    }
    history.push({ type: 'arena-advanced', from: arena, to: target, at: now });
  }
  if (project !== prior) project = { ...project, revision: prior.revision + 1 };
  const committed = await commitArenaProject(record, project, history);
  return committed.ok
    ? { ok: true as const, value: { ...committed.value, checkpointed: accepted.value.changed } }
    : committed;
};
