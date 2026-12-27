/**
 * Prints `true` or `false`: may the workflow go on with this submission issue (see
 * `lib/submission/withdrawal.ts`)? Used by `submission-process.yml`, `submission-review.yml` and
 * `submission-withdraw.yml`. Needs no dependencies and no network; the caller fetches the JSON.
 *
 *   node --experimental-strip-types tools/submission-wanted.ts --issue-file issue.json \
 *     [--auto-retry [--comments-file comments.json]]
 *
 * `--comments-file` additionally requires an automatic retry's issue to still be deferred (the
 * check before processing; after it, the run's own comments may change that).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { budgetDeferrals, mayProceed } from './lib/submission/withdrawal.ts';

const { values } = parseArgs({
  options: {
    'issue-file': { type: 'string' },
    'comments-file': { type: 'string' },
    'auto-retry': { type: 'boolean', default: false },
  },
});
if (!values['issue-file']) throw new Error('--issue-file is required');
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const autoRetry = values['auto-retry'];
let wanted = mayProceed(read(values['issue-file']), {
  webBotLogin: process.env.WEB_BOT_LOGIN,
  autoRetry,
});
if (wanted && autoRetry && values['comments-file']) {
  wanted = budgetDeferrals(read(values['comments-file'])).since !== null;
}
console.log(wanted);
