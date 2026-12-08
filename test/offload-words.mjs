// The "file is not on this disk" wording each platform prints, for tests that fake an offloaded file on any OS.
// macOS names iCloud and brctl; Linux and Windows print a generic sync-placeholder note (registry.mjs offloadNote).
import { offloadNote, offloadedWords } from '../plugin/templates/claude/tools/registry.mjs';

export { offloadNote };
export const MAC = process.platform === 'darwin';
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const WORDS = esc(offloadedWords()); // regex source: "offloaded by iCloud" or the generic words
export const HOW = MAC ? 'brctl download' : 'make it available offline'; // regex source: how to get the file back
export const re = (src, flags = '') => new RegExp(src.replaceAll('{W}', WORDS).replaceAll('{HOW}', HOW), flags);
