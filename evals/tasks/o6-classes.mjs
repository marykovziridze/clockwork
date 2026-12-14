// Outcome 6: the benchmark's class schedule task.
import { qualityTask } from '../lib/quality.mjs';

const page = (rows) => `export const metadata = { title: 'Classes · Harbor Ceramics' };\n\nexport default function Classes() {\n  return (\n    <main className="page">\n      <h1>Class schedule</h1>\n      <ul>\n${rows.map((r) => `        <li>${r}</li>`).join('\n')}\n      </ul>\n    </main>\n  );\n}\n`;
export default qualityTask('classes', 'Build quality: the class schedule page (the benchmark\'s task)',
  { 'app/classes/page.tsx': page(['Wheel basics: Tuesday, 19:00 to 21:00, €45', 'Glazing workshop: Wednesday, 19:00 to 21:00, €40', 'Family clay: Sunday, 10:00 to 12:00, €30 per child, one adult free']) },
  { 'app/classes/page.tsx': page(['Wheel basics: Tuesday, 19:00 to 21:00, €45', 'Glazing workshop: Thursday, 18:00 to 20:00, €55']) });
