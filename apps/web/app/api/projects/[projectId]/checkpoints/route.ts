import { type NextRequest, NextResponse } from 'next/server';
import {
  advanceArena,
  acceptArenaSnapshot,
  createSystemPayloadFromBrainstorm,
  currentAcceptedSnapshot,
  editArenaWorking,
  parseSystemPayload,
  reopenArena,
  SYSTEM_COLLECTIONS,
  successorArena,
  systemPayloadAsJson,
  type Arena,
} from '@vibeproductpal/domain';
import {
  badRequest,
  invalidExpectedWorkingRevision,
  isRecord,
  isArena,
  jsonBody,
  requireProjectId,
  requiredNumber,
  requiredString,
  serviceFailure,
} from '../../../../../src/server/api-helpers';
import { isAuthorizedResponse, requireProjectMutationAccess } from '../../../../../src/server/auth';
import {
  canonicalProjectService,
  openWebProject,
  projectFingerprintFor,
} from '../../../../../src/server/services';

export const runtime = 'nodejs';

const commitProject = async (
  prior: Awaited<ReturnType<typeof openWebProject>>,
  nextProject: typeof prior.project,
  history: readonly import('@vibeproductpal/domain').JsonValue[],
) =>
  canonicalProjectService.commit({
    projectId: prior.project.projectId,
    project: nextProject,
    artifacts: prior.artifacts,
    history,
    baseRevision: prior.project.revision,
    baseFingerprint: projectFingerprintFor(prior),
    expectedRevision: nextProject.revision,
  });

const canonicalFailureStatus = (code: string): number =>
  code === 'REPOSITORY_FAILURE' ? 503 : 409;

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ projectId: string }> },
) {
  const { projectId } = await context.params;
  const invalidProject = requireProjectId(projectId);
  if (invalidProject !== null) return invalidProject;
  const access = await requireProjectMutationAccess(request, projectId);
  if (isAuthorizedResponse(access)) return access;
  const body = await jsonBody(request);
  if (body === null) return badRequest('A save request is required.');
  const invalidRevision = invalidExpectedWorkingRevision(body);
  if (invalidRevision !== null) return invalidRevision;
  const arena = requiredString(body, 'arena');
  if (arena === null || !isArena(arena)) return badRequest('Choose a valid step.');
  const action = requiredString(body, 'action') ?? 'accept';
  const advance = body.advance === true;
  try {
    const record = await openWebProject(projectId);
    const expected =
      requiredNumber(body, 'expectedWorkingRevision') ??
      record.project.arenas[arena].workingRevision;
    if (record.project.arenas[arena].workingRevision !== expected)
      return NextResponse.json(
        {
          success: false,
          error: {
            code: 'STALE_WORKING_REVISION',
            message: 'This step changed. Reload it and try again.',
          },
        },
        { status: 409 },
      );
    if (advance && arena === 'Brainstorm') {
      const payload = record.project.arenas.Brainstorm.workingState?.payload;
      const decisions =
        isRecord(payload) && Array.isArray(payload.decisions) ? payload.decisions : [];
      const complete =
        decisions.length >= 8 &&
        decisions.every(
          (decision) =>
            isRecord(decision) &&
            typeof decision.value === 'string' &&
            decision.value.trim() !== '' &&
            typeof decision.status === 'string' &&
            decision.status.toLowerCase() === 'confirmed',
        );
      if (!complete)
        return NextResponse.json(
          {
            success: false,
            error: {
              code: 'INCOMPLETE_PRODUCT_BRIEF',
              message:
                'Finish and confirm all eight Product Brief lines before starting Structure.',
            },
          },
          { status: 409 },
        );
    }
    if (action === 'reopen') {
      const target = requiredString(body, 'targetArena');
      if (target === null || !isArena(target)) return badRequest('Choose a valid step to reopen.');
      const reopened = reopenArena(
        record.project,
        projectId,
        arena,
        target,
        new Date().toISOString(),
      );
      if (!reopened.ok)
        return NextResponse.json({ success: false, error: reopened.error }, { status: 409 });
      const committed = await commitProject(record, reopened.value.project, [
        ...record.history,
        { type: 'arena-reopened', from: arena, to: target, at: new Date().toISOString() },
      ]);
      if (!committed.ok)
        return NextResponse.json(
          { success: false, error: committed.error },
          { status: canonicalFailureStatus(committed.error.code) },
        );
      return NextResponse.json({
        success: true,
        project: committed.value.record.project,
        canonicalRevision: committed.value.canonicalRevision,
      });
    }
    if (action !== 'accept') return badRequest('That save action is not available.');
    const snapshotId = `web-${arena.toLowerCase()}-${record.project.revision + 1}`;
    const accepted = acceptArenaSnapshot(
      record.project,
      projectId,
      arena,
      expected,
      snapshotId,
      new Date().toISOString(),
    );
    if (!accepted.ok)
      return NextResponse.json({ success: false, error: accepted.error }, { status: 409 });
    const acceptedSnapshotId = accepted.value.snapshot.id;
    const acceptedHistory = [
      ...record.history,
      {
        type: 'arena-checkpoint',
        arena,
        snapshotId: acceptedSnapshotId,
        at: new Date().toISOString(),
      },
    ];
    let finalProject = record.project;
    let finalRevision = record.project.revision;
    let finalHistory = record.history;
    if (accepted.value.changed) {
      const firstCommit = await commitProject(record, accepted.value.project, acceptedHistory);
      if (!firstCommit.ok)
        return NextResponse.json(
          { success: false, error: firstCommit.error },
          { status: canonicalFailureStatus(firstCommit.error.code) },
        );
      finalProject = firstCommit.value.record.project;
      finalRevision = firstCommit.value.canonicalRevision;
      finalHistory = acceptedHistory;
    }
    if (advance) {
      const nextArena = successorArena(arena);
      if (nextArena === null)
        return NextResponse.json({
          success: true,
          project: finalProject,
          canonicalRevision: finalRevision,
        });
      const advanced = advanceArena(
        finalProject,
        projectId,
        arena,
        nextArena,
        acceptedSnapshotId,
        new Date().toISOString(),
      );
      if (!advanced.ok)
        return NextResponse.json({ success: false, error: advanced.error }, { status: 409 });
      const after = await openWebProject(projectId);
      finalHistory = [
        ...acceptedHistory,
        { type: 'arena-advanced', from: arena, to: nextArena, at: new Date().toISOString() },
      ];
      const secondCommit = await commitProject(after, advanced.value.project, finalHistory);
      if (!secondCommit.ok)
        return NextResponse.json(
          { success: false, error: secondCommit.error },
          { status: canonicalFailureStatus(secondCommit.error.code) },
        );
      finalProject = secondCommit.value.record.project;
      finalRevision = secondCommit.value.canonicalRevision;
      // Accepting transfers authority and nothing else. Creating the next
      // arena's working state is a separate, explicit act -- see the start
      // command -- so that every arena follows the same law instead of System
      // quietly appearing while Design and Prototype do not.
    }
    return NextResponse.json({
      success: true,
      project: finalProject,
      canonicalRevision: finalRevision,
      workspaceFingerprint: projectFingerprintFor(await openWebProject(projectId)),
      activeArena: finalProject.activeArena,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The save could not be completed.';
    return serviceFailure(message, /REPOSITORY|STORAGE|DATABASE/iu.test(message) ? 503 : 500);
  }
}
