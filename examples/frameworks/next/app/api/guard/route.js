import { createOutputGuard } from 'llm-output-guard-lite';

export const runtime = 'nodejs';
const guard = createOutputGuard();

export async function POST(request) {
  let body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid request JSON' }, { status: 400 });
  }
  const result = guard.check(body?.output);
  if (!result.allowed) return Response.json({ error: 'Output rejected' }, { status: 422 });
  return Response.json({ output: result.sanitizedOutput });
}
