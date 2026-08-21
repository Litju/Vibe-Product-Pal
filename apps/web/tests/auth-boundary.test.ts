import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';
import {
  hasRequiredProjectRole,
  requireAuthenticatedUser,
  requireProjectAccess,
} from '../src/server/auth';

const originalEnvironment = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnvironment };
});

const requestFor = (headers: Record<string, string> = {}) =>
  new NextRequest('http://localhost/api/projects/project-1', { headers });

describe('web cloud auth boundary', () => {
  it('does not treat a viewer as authorized for a mutation', () => {
    expect(hasRequiredProjectRole('viewer', 'editor')).toBe(false);
    expect(hasRequiredProjectRole('editor', 'editor')).toBe(true);
  });

  it('keeps the deterministic development identity behind the test-only seam', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'test');
    const response = await requireAuthenticatedUser(requestFor());
    expect(response).toBeInstanceOf(NextResponse);
    if (response instanceof NextResponse) expect(response.status).toBe(401);
  });

  it('does not accept the development identity in production when cloud authority is missing', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'production');
    delete process.env.DATABASE_URL;
    delete process.env.BETTER_AUTH_SECRET;
    delete process.env.BETTER_AUTH_URL;

    const response = await requireAuthenticatedUser(
      requestFor({ 'x-vpp-dev-identity': 'gate3-local' }),
    );
    expect(response).toBeInstanceOf(NextResponse);
    if (response instanceof NextResponse) expect(response.status).toBe(503);
  });

  it('fails closed before project access when production auth is not configured', async () => {
    Reflect.set(process.env, 'NODE_ENV', 'production');
    delete process.env.DATABASE_URL;
    delete process.env.BETTER_AUTH_SECRET;
    delete process.env.BETTER_AUTH_URL;

    const response = await requireProjectAccess(
      requestFor({ 'x-vpp-dev-identity': 'gate3-local' }),
      'project-1',
    );
    expect(response).toBeInstanceOf(NextResponse);
    if (response instanceof NextResponse) expect(response.status).toBe(503);
  });
});
