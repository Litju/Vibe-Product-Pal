import { type NextRequest } from 'next/server';
import { executeBoundTool } from '../../../../src/server/eve-tools';

export const runtime = 'nodejs';
/** Installing, building or testing an app is one long request. */
export const maxDuration = 300;

export async function POST(request: NextRequest) {
  return executeBoundTool(request);
}
