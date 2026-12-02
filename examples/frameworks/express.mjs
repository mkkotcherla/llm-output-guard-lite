import express from 'express';
import { createOutputGuard } from 'llm-output-guard-lite';

const guard = createOutputGuard();
export const app = express();
app.use(express.json({ limit: '16kb' }));
app.post('/guard', (req, res) => {
  const result = guard.check(req.body?.output);
  if (!result.allowed) return res.status(422).json({ error: 'Output rejected' });
  return res.json({ output: result.sanitizedOutput });
});
