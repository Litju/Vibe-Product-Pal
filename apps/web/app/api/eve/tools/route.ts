import { type NextRequest } from 'next/server';
import { executeBoundTool } from '../../../../src/server/eve-tools';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  return executeBoundTool(request);
}
