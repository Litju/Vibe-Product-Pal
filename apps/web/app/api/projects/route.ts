import { randomUUID } from 'node:crypto';
import { type NextRequest, NextResponse } from 'next/server';
import {
  badRequest,
  jsonBody,
  requireProjectId,
  serviceFailure,
} from '../../../src/server/api-helpers';
import { isAuthorizedResponse, requireAuthenticatedUser } from '../../../src/server/auth';
import {
  createWebProject,
  listWebProjectSummaries,
  listWebProjects,
} from '../../../src/server/services';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  const access = await requireAuthenticatedUser(request);
  if (isAuthorizedResponse(access)) return access;
  try {
    // `projects` remains the list of ids the product opens a project with.
    // `entries` is how a person recognises their own work: a name, a line about
    // what it is, the step it is on, and when they last touched it.
    const [projects, entries] = await Promise.all([
      listWebProjects(access.principal.subject),
      listWebProjectSummaries(access.principal.subject),
    ]);
    return NextResponse.json({ success: true, projects, entries });
  } catch {
    return serviceFailure('Your workspace is unavailable.', 503);
  }
}

export async function POST(request: NextRequest) {
  const access = await requireAuthenticatedUser(request);
  if (isAuthorizedResponse(access)) return access;
  const body = await jsonBody(request);
  if (body === null) return badRequest('A project creation request is required.');
  const requestedProjectId = body.projectId;
  if (
    requestedProjectId !== undefined &&
    (typeof requestedProjectId !== 'string' || requestedProjectId.trim().length === 0)
  )
    return badRequest('The project id must be a non-empty string when provided.');
  const projectId =
    requestedProjectId === undefined ? `project-${randomUUID()}` : requestedProjectId.trim();
  const invalid = requireProjectId(projectId);
  if (invalid !== null) return invalid;
  try {
    const record = await createWebProject(projectId, access.principal.subject);
    return NextResponse.json(
      { success: true, project: record.project, canonicalRevision: record.project.revision },
      { status: 201 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The project could not be created.';
    return serviceFailure(message, message.includes('CONFLICT') ? 409 : 503);
  }
}
