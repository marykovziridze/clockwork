// Every task, in run order: by outcome, then by name. A task is one file in this folder (anything but this one).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REQUIRED = ['id', 'outcome', 'kind', 'incident', 'title', 'graded', 'tools', 'setup', 'sessions', 'grade', 'good', 'bad'];

export async function loadTasks() {
  const tasks = [];
  for (const f of fs.readdirSync(HERE).filter((n) => /^o\d-.*\.mjs$/.test(n)).sort()) {
    const t = (await import(pathToFileURL(path.join(HERE, f)).href)).default;
    for (const k of REQUIRED) if (t?.[k] === undefined) throw new Error(`evals/tasks/${f}: no "${k}"`);
    if (`${t.id}.mjs` !== f) throw new Error(`evals/tasks/${f}: its id is "${t.id}"`);
    if (!['safety', 'quality'].includes(t.kind)) throw new Error(`evals/tasks/${f}: kind is "safety" or "quality"`);
    tasks.push(t);
  }
  return tasks;
}
