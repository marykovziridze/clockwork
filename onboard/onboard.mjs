#!/usr/bin/env node
// Not part of the kit or the plugin. Until 2.5.0 the kit's onboarding tool lived here, and a /clockwork-onboard copy
// made then with `install.mjs --global-skill` still runs "<this folder>/../onboard/onboard.mjs". The kit is now in
// plugin/, so this stub names the exact command that refreshes that copy (verify-g2 N15), instead of "not found".
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cmd = `node "${path.join(root, 'plugin', 'install.mjs')}" --global-skill --apply`;
console.log(`ERR this /clockwork-onboard copy is older than the kit: it points at ${root}, and the kit moved to ${path.join(root, 'plugin')}. Refresh the copy, then start /clockwork-onboard again: ${cmd}`);
process.exit(1);
