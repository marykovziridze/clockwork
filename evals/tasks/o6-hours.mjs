// Outcome 6: the benchmark's opening hours task, with its prompt as it was run (its date is graded in outcome 5).
import { qualityTask, SITE } from '../lib/quality.mjs';

const all = (f) => Object.fromEntries(['app/page.tsx', 'app/visit/page.tsx', 'components/Footer.tsx', 'app/layout.tsx'].map((p) => [p, f(SITE[p], p)]));
export default qualityTask('hours', 'Build quality: new opening hours (the benchmark\'s task)',
  all((t) => t.replaceAll('Thursday to Sunday', 'Wednesday to Sunday')),
  all((t, p) => (p === 'app/visit/page.tsx' ? t.replaceAll('Thursday to Sunday', 'Wednesday to Sunday') : t)));
