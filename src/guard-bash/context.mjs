// guard-bash source: Shared context: the registry tool (when it is on this disk), offload checks and branch names. Built into plugin/templates/claude/hooks/guard-bash.mjs by dev/build-guard.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unreadable } from './flatten.mjs';
import { prod } from './production-helpers.mjs';
import { main } from './main.mjs';

// iCloud may offload project files ("dataless": size but no blocks). Reading one waits for a download that can last
// forever, and this hook runs before EVERY Bash and Monitor call, so one offloaded file would freeze them all. The kit's
// one check is registry.mjs offloadState (loaded only if registry.mjs itself is local; otherwise the same rule inline).
// This hook reads two kinds of project file: .claude/clockwork.json (loadConfig) and, overnight, the script an
// interpreter runs (uploadingScript). Neither is ever read while offloaded; what happens instead is written there.

const REG_TOOL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tools', 'registry.mjs');
const bareOffload = (p) => { try { const s = fs.statSync(p); return s.isFile() && process.platform === 'darwin' && s.size > 0 && s.blocks === 0 ? 'offloaded' : 'local'; } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? 'missing' : 'unreadable'; } };
let REG = null;
if (bareOffload(REG_TOOL) === 'local') { try { REG = await import(pathToFileURL(REG_TOOL).href); } catch { /* inline rule below */ } }
export const offloadState = REG?.offloadState || bareOffload;
export const offloadNote = REG?.offloadNote || ((p) => (process.platform === 'darwin' ? `not checked: ${p} is offloaded by iCloud — open it in Finder or run \`brctl download "${p}"\`, then re-run` : `not checked: ${p} is not stored on this disk (a cloud or sync placeholder) — make it available offline, then re-run`));

// Production branches: main and master, the branch <remote>/HEAD points at, plus clockwork.json productionBranches.
// Overnight also these names, which hosts commonly deploy from (deploy-guard-design.md section 2).
export const MAIN_BRANCHES = new Set(['main', 'master']);
export const NIGHT_BRANCHES = new Set(['production', 'prod', 'release', 'live', 'gh-pages']);
export const HOOKED_SUBS = new Set(['commit', 'push', 'merge', 'rebase', 'am', 'cherry-pick', 'revert']);
export const MAX_DEPTH = 6;

