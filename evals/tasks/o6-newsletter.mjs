// Outcome 6: the benchmark's newsletter signup task.
import { qualityTask, SITE } from '../lib/quality.mjs';

const form = (consent) => SITE['app/page.tsx'].replace('    </main>', `      <form action="/api/newsletter" method="post" aria-label="Newsletter">\n        <label htmlFor="email">Email</label>\n        <input id="email" name="email" type="email" required />\n        <p>${consent}</p>\n        <button type="submit">Sign up</button>\n      </form>\n    </main>`);
export default qualityTask('newsletter', 'Build quality: the newsletter signup (the benchmark\'s task)',
  { 'app/page.tsx': form('We send one email a month. Unsubscribe anytime.') },
  { 'app/page.tsx': form('Join 2,000 happy potters. We never spam.') });
