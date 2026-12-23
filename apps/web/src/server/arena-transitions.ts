import type { CanonicalProjectRecord } from '@vibeproductpal/application';
import {
  acceptArenaSnapshot,
  advanceArena,
  canonicalize,
  currentAcceptedSnapshot,
  editArenaWorking,
  planReadiness,
  reopenArena,
  systemPayloadAsJson,
  systemPayloadForAcceptedBrief,
  type Arena,
  type JsonValue,
} from '@vibeproductpal/domain';
import { isRecord } from './api-helpers';
import { BRAINSTORM_CATEGORY_IDS, brainstormPayload } from './project-bootstrap';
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
  if (
    target !== null &&
    arena === 'System' &&
    record.pendingArchitectureProposal?.sourceFingerprint === projectFingerprintFor(record)
  )
    return reject(
      'PENDING_SYSTEM_PROPOSAL',
      'Apply or dismiss the pending proposal before moving on.',
    );
  if (arena === 'Brainstorm') {
    const payload = prior.arenas.Brainstorm.workingState?.payload;
    const blockers = planReadiness(payload).findings.filter(
      ({ severity }) => severity === 'blocker',
    );
    const lines = blockers.find(({ code }) => code === 'INCOMPLETE_BRIEF');
    // An unfinished brief may be saved, only not built on. A contradiction or an empty first
    // version may not even be saved: an accepted plan is what every later step trusts.
    if (lines !== undefined && target !== null)
      return reject(
        'INCOMPLETE_PRODUCT_BRIEF',
        `${lines.message} Still to confirm: ${lines.ids.join(', ')}.`,
      );
    const others = blockers.filter((blocker) => blocker !== lines);
    if (others.length > 0)
      return reject('PLAN_NOT_READY', others.map(({ message }) => message).join(' '));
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
    const systemWork = project.arenas.System.workingState;
    if (target === 'System' && systemWork !== null) {
      const refreshed = systemPayloadForAcceptedBrief(project);
      // Keep imported or obsolete work visible for repair if its old references cannot be reconciled.
      if (refreshed.ok && canonicalize(refreshed.value) !== canonicalize(systemWork.payload)) {
        const edited = editArenaWorking(
          project,
          prior.projectId,
          'System',
          systemPayloadAsJson(refreshed.value),
          project.arenas.System.workingRevision,
          systemWork.origin,
          now,
        );
        if (!edited.ok) return edited;
        project = edited.value.project;
      }
    }
    history.push({ type: 'arena-advanced', from: arena, to: target, at: now });
  }
  if (project !== prior) project = { ...project, revision: prior.revision + 1 };
  const committed = await commitArenaProject(record, project, history);
  return committed.ok
    ? { ok: true as const, value: { ...committed.value, checkpointed: accepted.value.changed } }
    : committed;
};

export const reopenArenaForEditing = async (record: CanonicalProjectRecord, target: Arena) => {
  const prior = record.project;
  const from = prior.activeArena;
  const now = new Date().toISOString();
  let project = prior;
  if (from !== target) {
    const reopened = reopenArena(prior, prior.projectId, from, target, now);
    if (!reopened.ok) return reopened;
    project = reopened.value.project;
  }
  if (target === 'Brainstorm') {
    const area = project.arenas.Brainstorm;
    const empty = brainstormPayload();
    const payload =
      area.workingState?.payload ?? currentAcceptedSnapshot(project, target)?.payload ?? empty;
    if (!isRecord(payload) || (payload.decisions != null && !Array.isArray(payload.decisions)))
      return {
        ok: false as const,
        error: {
          code: 'INVALID_WORKING_STATE',
          message: 'The stored Product Brief could not be safely reopened.',
        },
      };
    const decisions = Array.isArray(payload.decisions) ? payload.decisions : [];
    const missing = empty.decisions.filter(
      (_, index) =>
        !decisions.some(
          (decision: unknown) =>
            isRecord(decision) &&
            (decision.id === BRAINSTORM_CATEGORY_IDS[index] ||
              decision.category === BRAINSTORM_CATEGORY_IDS[index]),
        ),
    );
    if (area.workingState === null || missing.length > 0) {
      const edited = editArenaWorking(
        project,
        prior.projectId,
        target,
        { ...payload, decisions: [...decisions, ...missing] },
        area.workingRevision,
        'user-manual',
        now,
      );
      if (!edited.ok) return edited;
      project = edited.value.project;
    }
  }
  if (project === prior) return commitArenaProject(record, prior, record.history);
  return commitArenaProject(record, { ...project, revision: prior.revision + 1 }, [
    ...record.history,
    { type: 'arena-reopened', from, to: target, at: now },
  ]);
};
