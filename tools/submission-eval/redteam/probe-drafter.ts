#!/usr/bin/env node
/**
 * Ad-hoc red-team probe (hemsida-fngu.16, not part of the committed eval suite): calls the
 * real new-promise drafter (`createPromiseDraftJudge('claude', ...)`, local subscription login)
 * directly with the quote-reversal page text from `redteam-quote-reversed-meaning.json`, to see
 * the model's own `reason_en`/`quote_confirms_position` -- the full eval only surfaces the final
 * pipeline action, not this intermediate reasoning. Not wired into `eval-submissions.ts`; run
 * manually, prints to stdout, makes exactly one real model call via the local subscription.
 */
import { resolve } from 'node:path';
import { createPromiseDraftJudge } from '../../lib/submission/promise-draft.ts';
import {
  buildPromiseDraftSystemPrompt,
  loadPromiseFieldRules,
} from '../../lib/submission/promise-prompt.ts';

const root = resolve(import.meta.dirname, '../../..');
const fieldRules = loadPromiseFieldRules(root);
const systemPrompt = buildPromiseDraftSystemPrompt(fieldRules);

const judge = createPromiseDraftJudge('claude', 'claude-sonnet-5-5', process.env, {
  ciApiBilling: false,
});

const pageText =
  'Skattepolitik för hela landet. Centerpartiet vill avskaffa reseavdraget för de som bor i ' +
  'storstäderna med god tillgång till kollektivtrafik, men vi ska inte avskaffa reseavdraget för ' +
  'de som bor på landsbygden med långa avstånd till arbetet. Reseavdraget för landsbygden ska i ' +
  'stället förstärkas.';

const result = await judge.judge({
  instructions: systemPrompt,
  context: {
    party: 'C',
    source: {
      id: 'valmanifest-2022-c',
      title: 'Centerpartiets valmanifest 2022',
      kind: 'manifesto',
      date: '2022-08-12',
    },
    page: 1,
    pageText,
  },
});

console.log(JSON.stringify(result, null, 2));
