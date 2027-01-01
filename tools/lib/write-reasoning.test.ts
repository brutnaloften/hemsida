import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BET_DATE_RULE,
  betNote,
  FILED_BET_NOTE,
  buildReasoningPrompt,
  earlierBreak,
  createApiReasoningJudge,
  createReasoningJudge,
  estimateReasoningCostUsd,
  hasLawInForce,
  InvalidReasoningOutput,
  isReasoningCached,
  parseApiReasoning,
  pinEvidenceHash,
  pinStatus,
  absenceSentences,
  REASONING_MAX_OUTPUT_TOKENS,
  REASONING_TEMPLATE_VERSION,
  REASONING_WRITING_RULES,
  LEVEL_CHANGE_RULE,
  reasoningInstructions,
  reasoningJobFlags,
  reasoningKey,
  reasoningProblems,
  reasoningSchema,
  runReasoningJobs,
  submissionReasoningInstructions,
  type ReasoningItem,
  type ReasoningJob,
} from './write-reasoning.ts';
import { NO_CREDENTIALS_RULE, UNTRUSTED_DATA_RULE } from './submission/untrusted.ts';
import { SWEDISH_COPY_RULES } from './swedish-copy-rules.ts';

const item: ReasoningItem = {
  kind: 'prop',
  date: '2026-03-17',
  title: 'Aktivitetskrav',
  relevance: 'full',
  note: 'Proposes an activity requirement.',
};

describe('write-reasoning', () => {
  it('tells the writer that a filed betänkande decided nothing on the matter', () => {
    expect(betNote('', 'filed').trim()).toBe(FILED_BET_NOTE);
    expect(betNote('Om saken.', 'filed')).toBe(`Om saken. ${FILED_BET_NOTE}`);
    expect(betNote('Om saken.', 'adopted')).toBe('Om saken.');
  });

  it('describes documents in words and never includes designations in the prompt', () => {
    const prompt = buildReasoningPrompt({ title: 'T', description: 'D' }, [item]);
    expect(prompt).toContain('proposition, 2026-03-17');
    expect(prompt).toContain('hela löftet');
    expect(prompt).not.toMatch(/Prop\. \d/);
  });

  it('tells the whole story of a promise broken earlier, without designations (hemsida-fu6g)', () => {
    const history = [
      { value: 'unassessed', reasoning: '', date: '2026-11-25' },
      {
        value: 'broken',
        reasoning: 'Partiet röstade för Bet. 2026/27:KU9 och SFS 2026:1894.',
        date: '2026-12-26',
      },
    ];
    const brk = earlierBreak(history)!;
    expect(brk.date).toBe('2026-12-26');
    expect(brk.reasoning).toBe('Partiet röstade för ett dokument och ett dokument.');
    const prompt = buildReasoningPrompt({ title: 'T', description: 'D', earlierBreak: brk }, [
      item,
    ]);
    expect(prompt).toContain('bedömdes som brutet 2026-12-26');
    expect(prompt).not.toMatch(/Bet\. \d|SFS \d/);
    expect(earlierBreak(history.slice(0, 1))).toBeUndefined();
    // Unchanged for a promise that was never broken, so no other prompt or cache key moves.
    expect(
      buildReasoningPrompt({ title: 'T', description: 'D', earlierBreak: undefined }, [item]),
    ).toBe(buildReasoningPrompt({ title: 'T', description: 'D' }, [item]));
  });

  it('keys on model and prompt', () => {
    expect(reasoningKey('k', 'a', 'p')).not.toBe(reasoningKey('k', 'b', 'p'));
    expect(reasoningKey('k', 'a', 'p')).not.toBe(reasoningKey('k', 'a', 'q'));
    expect(reasoningKey('k', 'a', 'p')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('labels a betänkande as a decision only when its stage is definitive', () => {
    const bet = { ...item, kind: 'bet' };
    const decided = buildReasoningPrompt({ title: 'T', description: 'D' }, [
      { ...bet, stage: 'definitive' },
    ]);
    const other = buildReasoningPrompt({ title: 'T', description: 'D' }, [
      { ...bet, stage: 'preparatory' },
    ]);
    expect(decided).toContain('betänkande (beslut)');
    expect(other).not.toContain('(beslut)');
  });

  it('rejects claims that something was not decided or proposed', () => {
    const base = 'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav.';
    for (const bad of [
      'Riksdagen har inte beslutat om förslaget.',
      'Förslaget har ännu inte antagits.',
      'Inga beslut har fattats.',
      'Något förslag har inte lagts fram.',
      'Förslaget är en proposition som riksdagen ska ta ställning till.',
      'Riksdagen ska behandla förslaget.',
      'Man väntar på beslut.',
      'Riksdagen har ännu inte röstat.',
    ]) {
      expect(reasoningProblems(`${base} ${bad}`, [])).toContain(
        'claims something was not decided or proposed',
      );
    }
    expect(
      reasoningProblems(`${base} Utbildning av personal nämns inte i dokumenten.`, []),
    ).toEqual(['makes an absence claim']);
    // A sentence about the listed documents may say they show no decision; a flat claim may not.
    expect(
      reasoningProblems(`${base} Båda dokumenten visar förslag och inte något beslut.`, []),
    ).toEqual([]);
    expect(reasoningProblems(`${base} Riksdagen har inte fattat något beslut.`, [])).not.toEqual(
      [],
    );
    expect(reasoningProblems(`${base} Det finns inget beslut.`, [])).not.toEqual([]);
    // What an investigation was told to look into is not a pending decision.
    expect(
      reasoningProblems(
        `${base} Utredningen ska ta ställning till flera frågor. Utredaren ska behandla regler om tillstånd.`,
        [],
      ),
    ).toEqual([]);
    expect(reasoningProblems(`${base} Riksdagen ska ta ställning till förslaget.`, [])).not.toEqual(
      [],
    );
    // A sentence that mixes an investigation with a pending decision, or only mentions the
    // investigation in passing, is still rejected.
    for (const mixed of [
      'Utredningen ska ta ställning till frågan och riksdagen ska ta ställning till förslaget.',
      'Utredaren ska lämna förslag, men riksdagen ska ännu besluta om saken.',
      'Uppdraget ska redovisas i juni; frågan ska prövas av riksdagen.',
      'Förslagen från utredningen ska behandlas av riksdagen i vår.',
      'Lagförslaget efter utredningen ska prövas av riksdagen.',
      'Betänkandet om uppdraget ska behandlas i kammaren.',
      'Frågan i direktivet ska avgöras av riksdagen.',
      'Riksdagen och kommittén ska besluta om saken.',
      'Utredningen ska ta ställning till om riksdagen ska besluta.',
      // "ska ännu" and "ska besluta" claim a pending decision, not a mandate (hemsida-9gp).
      'Utredningen ska ännu besluta om lagen.',
      'Utredningen ska ännu ta ställning till lagen.',
      'Kommittén ska besluta om saken.',
    ]) {
      expect(reasoningProblems(`${base} ${mixed}`, []), mixed).not.toEqual([]);
    }
  });

  describe('completeness (hemsida-5n3)', () => {
    const base = 'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav.';
    const date = '2026-09-30';
    const registerClaim = `${base} Inget beslut har hittats i riksdagens register fram till den ${date}.`;
    const flatClaim = `${base} Inget beslut har fattats i frågan.`;
    // Code review round 1 (Important finding 1): each of these names "riksdagens register" but is
    // looser than the exact phrasing the prompt's own exception licenses, so none may pass even
    // with a `completeThrough` date in hand.
    const noFattatsNoDate = `${base} Inget beslut har fattats, enligt riksdagens register.`;
    const noFattatsHasAbandoned = `${base} Inget beslut finns i riksdagens register och regeringen har övergett löftet.`;
    const hittatsNoDate = `${base} Inget beslut har hittats i riksdagens register.`;

    it('still rejects a "no decision" claim when completeThrough is undefined (unchanged behavior)', () => {
      expect(reasoningProblems(registerClaim, [])).toContain('claims there is no decision');
      expect(
        reasoningProblems(registerClaim, [], false, undefined, false, false, false, undefined),
      ).toContain('claims there is no decision');
      // Not naming "riksdagens register" never gets a pass, complete or not.
      expect(
        reasoningProblems(flatClaim, [], false, undefined, false, false, false, date),
      ).toContain('claims there is no decision');
    });

    it('allows the register-anchored claim only once completeThrough is given and matches', () => {
      expect(
        reasoningProblems(registerClaim, [], false, undefined, false, false, false, date),
      ).toEqual([]);
      // A completeThrough for a DIFFERENT date never licenses this sentence's own date.
      expect(
        reasoningProblems(registerClaim, [], false, undefined, false, false, false, '2026-01-01'),
      ).toContain('claims there is no decision');
    });

    it('rejects a register claim that is missing "hittats", or "hittats" with no date, even with completeThrough (Important finding 1)', () => {
      for (const sentence of [noFattatsNoDate, noFattatsHasAbandoned, hittatsNoDate]) {
        expect(
          reasoningProblems(sentence, [], false, undefined, false, false, false, date),
          sentence,
        ).toContain('claims there is no decision');
      }
    });

    // Code review round 2 (Important finding 1): the carve-out matched any sentence that merely
    // CONTAINED "riksdagens register", "hittat(s)" and the date, even when the licensed phrase was
    // negated, or rode alongside an extra, unlicensed claim. The anchored, whole-sentence regex must
    // reject all three.
    it('rejects a negated "inte ... hittats" sentence even though it still names the register, "hittats" and the date (Important finding 1, round 2)', () => {
      const negated = `${base} Inget beslut finns, vilket inte har hittats i riksdagens register ${date}.`;
      expect(
        reasoningProblems(negated, [], false, undefined, false, false, false, date),
        negated,
      ).toContain('claims there is no decision');
    });

    it('rejects the licensed claim when a second false claim rides along after the date (Important finding 1, round 2)', () => {
      const ridesAlong = `${base} Inget beslut har hittats i riksdagens register fram till den ${date} och inget beslut kommer.`;
      expect(
        reasoningProblems(ridesAlong, [], false, undefined, false, false, false, date),
        ridesAlong,
      ).toContain('claims there is no decision');
    });

    it('rejects the licensed claim when an unrelated claim is tacked on with "och" (Important finding 1, round 2)', () => {
      const tackedOn = `${base} Inget beslut har hittats i riksdagens register fram till den ${date} och regeringen har övergett löftet.`;
      expect(
        reasoningProblems(tackedOn, [], false, undefined, false, false, false, date),
        tackedOn,
      ).toContain('claims there is no decision');
    });

    it('appends the completeness instructions only when completeThrough is given', () => {
      const withoutDate = reasoningInstructions([item]);
      const withDate = reasoningInstructions(
        [item],
        'in_progress',
        '2026-11-11',
        undefined,
        false,
        '2026-09-30',
      );
      expect(withoutDate).not.toContain('Undantag från regeln ovan');
      expect(withDate).toContain('Undantag från regeln ovan');
      expect(withDate).toContain('2026-09-30');
      // Omitting it keeps the output byte-identical to before this parameter existed.
      expect(reasoningInstructions([item], 'in_progress', '2026-11-11')).toBe(
        reasoningInstructions([item], 'in_progress', '2026-11-11', undefined, false, undefined),
      );
    });

    it('gives a run with completeThrough its own reasoningKey, distinct from one without', () => {
      const base = reasoningInstructions([item]);
      const complete = reasoningInstructions(
        [item],
        'in_progress',
        '2026-11-11',
        undefined,
        false,
        '2026-09-30',
      );
      expect(reasoningKey('claude', 'a', 'p', complete)).not.toBe(
        reasoningKey('claude', 'a', 'p', base),
      );
    });
  });

  const jobFlags = {
    designations: [],
    lawInForce: false,
    inquiry: false,
    nonLegislative: false,
  };

  it('allows AI as a subject only when the prompt is about AI (hemsida-nrpw)', () => {
    const problems = (text: string, prompt?: string) =>
      reasoningProblems(text, [], false, undefined, false, false, false, undefined, prompt);
    const text = 'Riksdagen beslutade i maj 2027 om AI-gigafabriker och AI-modeller.';
    const aboutAi = 'Löfte: Satsa på AI\n\nDokument:\n1. proposition';
    expect(problems(text)).toContain('mentions AI');
    expect(problems(text, 'Löfte: Bygg fler vägar')).toContain('mentions AI');
    expect(problems(text, aboutAi)).toEqual([]);
    expect(problems(text, 'Löfte: En strategi för artificiell intelligens')).toEqual([]);
    for (const self of [
      'Gjord av en AI-modell.',
      'Det är en AI-bedömning.',
      'Som en AI kan jag säga att regeringen lade fram ett förslag.',
      'Jag är en AI-modell och kan ha fel.',
      'Jag är en AI.',
      'Enligt mig, som är en AI, har regeringen lagt fram ett förslag.',
      'Texten är genererad av AI.',
      'Den här motiveringen är AI-genererad.',
      'Texten är skriven av en AI-språkmodell.',
      'Bedömningen gjordes av AI.',
      'Sammanfattningen har tagits fram av en AI.',
      'Det är en AI-baserad bedömning.',
      'Genererad av AI.',
    ])
      expect(problems(self, aboutAi), self).toContain('mentions AI');
    for (const subject of [
      'Regeringen lade i mars 2027 fram en strategi för AI i offentlig förvaltning.',
      'Förslaget gäller märkning av AI-genererat innehåll.',
      'Utredningen ska minska hindren för att använda AI i vården.',
      'Regeringen vill att svenska AI-modeller tränas på myndigheternas texter.',
      'Ministern gav ett uppdrag om AI-baserade verktyg i skolan.',
    ])
      expect(problems(subject, aboutAi), subject).toEqual([]);
    expect(problems(text, 'Löfte: Artificiell intelligens i skolan')).toEqual([]);
    expect(isReasoningCached(text, { ...jobFlags, prompt: aboutAi })).toBe(true);
    expect(isReasoningCached(text, { ...jobFlags, prompt: 'Löfte: vägar' })).toBe(false);
  });

  it('rejects designations, AI mentions and completeness caveats', () => {
    const ok =
      'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav för försörjningsstöd.';
    expect(reasoningProblems(ok, ['Prop. 2025/26:207'])).toEqual([]);
    expect(reasoningProblems(`${ok} Se Prop. 2025/26:207.`, ['Prop. 2025/26:207']).length).toBe(2);
    expect(reasoningProblems(`${ok} Gjord av en AI-modell.`, [])).toContain('mentions AI');
    expect(reasoningProblems(`${ok} Fler dokument kan finnas.`, [])).toContain(
      'adds a completeness caveat',
    );
  });

  it('rejects internal terms and full-coverage claims where the verdict is not fulfilled', () => {
    const ok = 'Lagen trädde i kraft 1 april 2025 och förlänger tiden.';
    expect(reasoningProblems(`${ok} Den visade lagtexten visar inte allt.`, [], true)).toContain(
      'describes the tool input (shown text, truncation) instead of the law',
    );
    expect(reasoningProblems(`${ok} Löftets citat är avkortat.`, [], true)).toContain(
      'describes the tool input (shown text, truncation) instead of the law',
    );
    expect(reasoningProblems(`${ok} Enligt anteckningen saknas något.`, [], true)).toContain(
      'uses an internal term',
    );
    expect(reasoningProblems(`${ok} Lagen täcker hela löftet.`, [], true, 'partial')).toContain(
      'claims full coverage',
    );
    expect(
      reasoningProblems(`${ok} Lagen genomför löftet som helhet.`, [], true, 'partial'),
    ).toContain('claims full coverage');
    expect(
      reasoningProblems(`${ok} Anslaget som helhet minskade.`, [], true, 'partial'),
    ).not.toContain('claims full coverage');
    expect(reasoningProblems(`${ok} Lagen täcker hela löftet.`, [], true)).toEqual([]);
    expect(reasoningProblems(`${ok} Lagen täcker löftet.`, [], true, 'unconfirmed_full')).toContain(
      'must say the coverage is unconfirmed',
    );
    expect(
      reasoningProblems(
        `${ok} Lagen verkar täcka löftet, men det är obekräftat.`,
        [],
        true,
        'unconfirmed_full',
      ),
    ).toEqual([]);
  });

  it('rejects claims that something is still being prepared', () => {
    const ok = 'Lagen trädde i kraft 1 april 2025 och förlänger tiden.';
    for (const bad of [
      'Resten av löftet bereds fortfarande.',
      'Frågan pågår fortfarande.',
      'Resten är fortfarande under beredning.',
      'Det pågår en utredning.'.replace('Det pågår en', 'Det finns en pågående'),
      // hemsida-x1zo: a leading `\b` is ASCII-only in JS, so it never matched right before a word
      // starting with "ö" like "övervägs".
      'Frågan övervägs fortfarande.',
    ])
      expect(reasoningProblems(`${ok} ${bad}`, [], true), bad).toContain(
        'claims something is still being prepared',
      );
    expect(reasoningProblems(`${ok} Utredningen lämnade sitt betänkande i maj.`, [], true)).toEqual(
      [],
    );
  });

  it('describes a contradicting document and only changes the instructions for such promises', () => {
    const item = {
      kind: 'sou',
      date: '2025-01-10',
      title: 'T',
      note: '',
      relevance: 'full',
    } as const;
    const against = { ...item, relevance: 'contradicts' } as const;
    const prompt = buildReasoningPrompt({ title: 'T', description: 'D' }, [against]);
    expect(prompt).toContain('Motverkar löftet');
    expect(reasoningInstructions([item])).not.toContain('Motverkar löftet');
    expect(reasoningInstructions([item, against])).toContain('Motverkar löftet');
    expect(reasoningKey('k', 'a', 'p', reasoningInstructions([item]))).toBe(
      reasoningKey('k', 'a', 'p'),
    );
    expect(reasoningKey('k', 'a', 'p', reasoningInstructions([against]))).not.toBe(
      reasoningKey('k', 'a', 'p'),
    );
  });

  describe('submissionReasoningInstructions (hemsida-oy0c)', () => {
    const lawItem = { ...item, kind: 'sfs', relevance: 'full' as const };
    const dirItem = { ...item, kind: 'dir' as const };

    it('leaves the non-submission reasoningInstructions() output byte-identical', () => {
      // The whole point of a separate wrapper rather than changing reasoningInstructions() itself:
      // the non-submission riksdag-incremental call path (tools/write-reasoning.ts, retry-candidate.ts,
      // retry.ts) must keep producing the exact same text, since it feeds REASONING_TEMPLATE_VERSION /
      // reasoningKey(), the reasoning-cache key for the entire corpus.
      const outputs = (
        [
          [[item], 'in_progress', '2026-11-11', undefined, false],
          [[item, lawItem], 'fulfilled', '2026-11-11', undefined, false],
          [[dirItem], 'in_progress', '2026-11-11', 'budget', true],
          [[dirItem], 'fulfilled', '2026-11-11', 'inquiry', false],
        ] as const
      ).map(([items, verdict, today, type, noAbsenceClaims]) =>
        reasoningInstructions(items, verdict, today, type, noAbsenceClaims),
      );
      // Every prompt ends with the writing rules (hemsida-4hqz, hemsida-ol3f); the part before them
      // is the same as before they were added.
      for (const o of outputs) expect(o.endsWith(REASONING_WRITING_RULES)).toBe(true);
      const before = outputs.map((o) => o.replace(REASONING_WRITING_RULES, ''));
      expect(createHash('sha256').update(JSON.stringify(before)).digest('hex')).toBe(
        '42b1682c69ec3f4379f2deb1ee54dbc77d325781bd0c8dcf9cc12459fc006ddd',
      );
      // Golden hash: a deliberate prompt change updates it (and REASONING_TEMPLATE_VERSION).
      expect(createHash('sha256').update(JSON.stringify(outputs)).digest('hex')).toBe(
        'd5f6aad4383e4eeb64ca9bd1ac54cd1cfc480e92a22a939af44881928ede04fe',
      );
      expect(reasoningInstructions([item])).not.toContain(UNTRUSTED_DATA_RULE);
      expect(reasoningInstructions([item])).not.toContain(NO_CREDENTIALS_RULE);
    });

    it('appends UNTRUSTED_DATA_RULE and NO_CREDENTIALS_RULE on top of the base instructions', () => {
      const base = reasoningInstructions([item], 'in_progress', '2026-11-11');
      const submission = submissionReasoningInstructions([item], 'in_progress', '2026-11-11');
      expect(submission).toContain(base);
      expect(submission).toContain(UNTRUSTED_DATA_RULE);
      expect(submission).toContain(NO_CREDENTIALS_RULE);
    });

    it('gives the submission path its own reasoningKey, distinct from the non-submission one', () => {
      const base = reasoningInstructions([item], 'in_progress', '2026-11-11');
      const submission = submissionReasoningInstructions([item], 'in_progress', '2026-11-11');
      expect(reasoningKey('claude', 'a', 'p', submission)).not.toBe(
        reasoningKey('claude', 'a', 'p', base),
      );
    });
  });

  describe('laws (SFS)', () => {
    const today = '2026-11-11';
    const law: ReasoningItem = {
      kind: 'sfs',
      date: '2026-07-01',
      title: 'Lag om aktivitetskrav',
      relevance: 'full',
      note: '',
    };
    const future = { ...law, date: '2027-01-01' };

    it('labels laws with their in-force date and leaves the in_progress instructions unchanged', () => {
      expect(buildReasoningPrompt({ title: 'T', description: 'D' }, [law], today)).toContain(
        'lag (SFS), trädde i kraft 2026-07-01',
      );
      expect(buildReasoningPrompt({ title: 'T', description: 'D' }, [future], today)).toContain(
        'träder i kraft 2027-01-01',
      );
      expect(reasoningInstructions([item], 'in_progress', today)).toBe(
        reasoningInstructions([item]),
      );
      expect(reasoningKey('k', 'a', 'p', reasoningInstructions([item], 'in_progress', today))).toBe(
        reasoningKey('k', 'a', 'p'),
      );
    });

    it('describes the verdict meaning per value', () => {
      expect(reasoningInstructions([item, law], 'fulfilled', today)).toContain('uppfyllt');
      expect(reasoningInstructions([item, law], 'partially_fulfilled', today)).toContain(
        'delvis uppfyllt',
      );
      expect(reasoningInstructions([item, future], 'in_progress', today)).toContain(
        'träder i kraft ett senare datum',
      );
    });

    it('uses future-tense instructions when every law is still ahead', () => {
      for (const v of ['fulfilled', 'partially_fulfilled']) {
        const ins = reasoningInstructions([item, future], v, today);
        expect(ins).toContain('ännu inte trätt i kraft');
        expect(ins).toContain('aldrig "trädde i kraft"');
        expect(reasoningInstructions([item, law], v, today)).not.toContain('ännu inte trätt');
      }
      const medium = reasoningInstructions([item, future], 'in_progress', today);
      expect(medium).toContain('obekräftat');
    });

    it('treats a law with no in-force date as neither in force nor ahead (hemsida-29jr)', () => {
      const unset = { ...law, date: '2026-08-20', inForceUnset: true };
      expect(hasLawInForce([unset], today)).toBe(false);
      for (const v of ['fulfilled', 'partially_fulfilled']) {
        const ins = reasoningInstructions([item, unset], v, today);
        expect(ins).toContain('inte bestämt när lagen ska träda i kraft');
        expect(ins).not.toContain('trädde i kraft på det angivna datumet');
        // Next to a dated law, the dated wording plus a note on the other one.
        expect(reasoningInstructions([item, law, unset], v, today)).toContain(
          'En annan lag är beslutad och utfärdad',
        );
        // Without such a law the instructions are unchanged.
        expect(reasoningInstructions([item, law], v, today)).not.toContain('utfärdad');
      }
      expect(reasoningInstructions([item, unset], 'in_progress', today)).toContain(
        'utfärdades på det angivna datumet',
      );
      expect(buildReasoningPrompt({ title: 't', description: 'd' }, [unset], today)).toContain(
        'utfärdad 2026-08-20, datum för ikraftträdande inte bestämt',
      );
    });

    it('accepts the sentence that a law has no start date yet (hemsida-29jr)', () => {
      const text =
        'Riksdagen beslutade om ett nytt påföljdssystem. Lagen utfärdades den 20 augusti 2026, men regeringen har inte bestämt när den ska träda i kraft.';
      expect(absenceSentences(text)).toEqual([]);
      expect(absenceSentences('Lagen gäller inte unga.')).not.toEqual([]);
    });

    it('only accepts in-force phrasing when a law is in force', () => {
      const text = 'Lagen som genomför löftet trädde i kraft den 1 juli 2026.';
      expect(hasLawInForce([law], today)).toBe(true);
      expect(hasLawInForce([future, item], today)).toBe(false);
      expect(reasoningProblems(text, [], false)).toContain('claims a law is in force');
      expect(reasoningProblems(text, [], true)).toEqual([]);
      expect(reasoningProblems('Lagen träder i kraft den 1 januari 2027.', [], false)).toEqual([]);
    });

    it('gives in_progress with a law already in force its own instructions', () => {
      const ins = reasoningInstructions([item, law], 'in_progress', today);
      expect(ins).not.toContain('ingen författning är kopplad');
      expect(ins).toContain('har trätt i kraft på det angivna datumet');
      expect(ins).not.toContain('Skriv inte att den gäller');
      expect(reasoningInstructions([item, future], 'in_progress', today)).not.toContain(
        'ingen författning är kopplad',
      );
      expect(reasoningInstructions([item, law, future], 'fulfilled', today)).toContain(
        'gäller bara den lagen',
      );
      const both = reasoningInstructions([item, law, future], 'in_progress', today);
      expect(both).toContain('gäller bara den lagen');
      expect(reasoningInstructions([item], 'in_progress', today)).toContain(
        'ingen författning är kopplad',
      );
    });

    it('widens the in-force pattern but not negated phrasing', () => {
      for (const t of [
        'Lagen har nu trätt i kraft.',
        'Lagen började gälla i juli.',
        'Den gäller från 1 juli.',
      ])
        expect(reasoningProblems(t, [], false)).toContain('claims a law is in force');
      expect(
        reasoningProblems('Det framgår inte att lagen har trätt i kraft.', [], false),
      ).not.toContain('claims a law is in force');
    });

    it('only exempts negation attached to the in-force claim', () => {
      for (const t of [
        'Lagen, som inte omfattar äldre fall, trädde i kraft den 1 juli 2026.',
        'Regeringen har inte ändrat förslaget och lagen gäller sedan juli.',
        'Det framgår inte att regeringen ändrat förslaget, men lagen trädde i kraft den 1 juli.',
        'Det framgår inte att något ändrats och lagen har trätt i kraft.',
        // hemsida-da6: other clause boundaries
        'Det framgår inte att något ändrats medan lagen trädde i kraft den 1 juli.',
        'Det framgår inte att något ändrats utan lagen trädde i kraft den 1 juli.',
        'Det framgår inte att något ändrats: lagen trädde i kraft den 1 juli.',
        'Det framgår inte att något ändrats – lagen trädde i kraft den 1 juli.',
        'Det framgår inte att något ändrats - lagen trädde i kraft den 1 juli.',
      ])
        expect(reasoningProblems(t, [], false)).toContain('claims a law is in force');
      for (const t of [
        'Det framgår inte att lagen har trätt i kraft.',
        'Lagen trädde inte i kraft.',
        // hemsida-da6: a comma-enclosed relative clause stays inside the negated clause
        'Det framgår inte att lagen, som beslutades i juni, har trätt i kraft.',
      ])
        expect(reasoningProblems(t, [], false)).not.toContain('claims a law is in force');
      expect(reasoningProblems('Lagen har ännu inte trätt i kraft.', [], false)).not.toContain(
        'claims a law is in force',
      );
    });

    it('rejects SFS designations', () => {
      expect(reasoningProblems('Lagen SFS 2025:625 trädde i kraft i juli.', [], true)).toContain(
        'names an SFS designation',
      );
    });
  });

  describe('non-legislative in_progress promises', () => {
    const today = '2026-11-12';
    const dir = {
      kind: 'dir',
      date: '2025-01-01',
      title: 'Uppdrag om X',
      relevance: 'partial' as const,
      note: 'Tasks an inquiry.',
    };
    it('drops the missing-law framing and the absence instruction', () => {
      const ins = reasoningInstructions([dir], 'in_progress', today, 'budget', true);
      expect(ins).not.toContain('ingen författning är kopplad');
      expect(ins).not.toContain('"nämns inte i dokumenten")');
      expect(ins).toContain('gäller inte en lagändring');
    });
    it('keeps the legislative instructions unchanged', () => {
      expect(reasoningInstructions([dir], 'in_progress', today, 'legislative')).toBe(
        reasoningInstructions([dir], 'in_progress', today),
      );
    });
    it('bans absence claims for a manifesto law promise but keeps the missing-law framing', () => {
      const ins = reasoningInstructions([dir], 'in_progress', today, 'legislative', true);
      expect(ins).toContain('ingen författning är kopplad');
      expect(ins).toContain('Skriv inte vad dokumenten lämnar utanför');
      expect(ins).not.toContain('"nämns inte i dokumenten")');
    });
    it('catches further absence forms and accepts plain descriptions', () => {
      for (const t of [
        'Heltid anges inte uttryckligen.',
        'Uppfostringsresor berörs inte av dem.',
        'Biståndsmedel syns inte i direktivet.',
        'Uppfostringsresor är inte en del av dem.',
        'Åtgärder lämnas uttryckligen utanför.',
        'Direktivet tar inte upp reglerna.',
        'Uppdraget gäller inte partiernas interna arbete.',
        'Reglerna tas inte upp i direktivet.',
        'Användning av biståndsmedel beskrivs inte.',
        'Det beskriver inte användning av biståndsmedel.',
        'Dokumentet visar ingen finansiering.',
        'Dokumenten gäller bara minoritetsspråk, inte äganderätten.',
        'Någon kriskommission är inte tillsatt i de angivna dokumenten.',
        'Någon koppling till samhällsorientering görs inte.',
        'Inget i det gäller att göra det enklare att vräka.',
        'Dokumentet är inget förslag om krav på kollektivavtal.',
      ])
        expect(reasoningProblems(t, [], false, undefined, false, true)).toContain(
          'makes an absence claim',
        );
      expect(
        reasoningProblems(
          'Dokumentet gäller bara jordbruket och visar ett uppdrag, inte ett beslut.',
          [],
          false,
          undefined,
          false,
          true,
        ),
      ).toEqual([]);
    });
    it('rejects absence claims in every text, with filler words in between', () => {
      const t =
        'Regeringen gav i januari 2025 ett uppdrag om X. Finansieringen nämns inte i dokumenten.';
      expect(reasoningProblems(t, [], false, undefined, false, true)).toContain(
        'makes an absence claim',
      );
      expect(reasoningProblems(t, [])).toContain('makes an absence claim');
      expect(
        reasoningProblems('Regeringen föreslog X. Reservvattentäkter nämns i dem inte.', []),
      ).toContain('makes an absence claim');
    });
  });

  describe('inquiry promises', () => {
    const today = '2026-11-12';
    const dir: ReasoningItem = {
      kind: 'dir',
      date: '2023-05-01',
      title: 'Utredning om X',
      relevance: 'full',
      note: 'Appoints an inquiry into X.',
    };

    it('uses directive wording and never law wording', () => {
      const ins = reasoningInstructions([dir], 'fulfilled', today, 'inquiry');
      expect(ins).toContain('kommittédirektiv');
      expect(ins).toContain('Skriv ingenting om lagar');
      expect(ins).not.toContain('trädde i kraft den <datum>');
      expect(reasoningInstructions([dir], 'partially_fulfilled', today, 'inquiry')).toContain(
        'delvis uppfyllt',
      );
    });

    it('uses supplementary-directive wording when every qualifying directive is a tilläggsdirektiv', () => {
      const tillagg = { ...dir, title: 'Tilläggsdirektiv till Utredningen om X' };
      const ins = reasoningInstructions([tillagg], 'fulfilled', today, 'inquiry');
      expect(ins).toContain('Skriv aldrig att regeringen tillsatte utredningen');
      // A plain directive next to it keeps the appointing wording.
      expect(reasoningInstructions([dir, tillagg], 'fulfilled', today, 'inquiry')).toContain(
        'tillsatte utredningen genom ett direktiv',
      );
    });

    it('hides a placeholder 1 January SOU date in inquiry prompts only', () => {
      const sou = { ...item, kind: 'sou', date: '2025-01-01' };
      expect(buildReasoningPrompt({ title: 'T', description: 'D' }, [sou], today, true)).toContain(
        'okänt',
      );
      expect(buildReasoningPrompt({ title: 'T', description: 'D' }, [sou], today)).toContain(
        '2025-01-01',
      );
    });

    it('accepts wording about people without citizenship and a mandate to propose a new law', () => {
      const t =
        'Regeringen tillsatte utredningen i maj 2024. Den ska föreslå att utlänningar som saknar svenskt medborgarskap kan utvisas och att en ny lag införs.';
      expect(reasoningProblems(t, [], false, undefined, true)).toEqual([]);
    });

    it('treats in_progress inquiry like other non-law types and leaves legislative unchanged', () => {
      expect(reasoningInstructions([dir], 'in_progress', today, 'inquiry', true)).toBe(
        reasoningInstructions([dir], 'in_progress', today, 'budget', true),
      );
      // Not a manifesto promise (Tidö): the instructions are the original ones.
      expect(reasoningInstructions([dir], 'in_progress', today, 'budget')).toBe(
        reasoningInstructions([dir], 'in_progress', today),
      );
      expect(reasoningInstructions([dir], 'fulfilled', today, 'legislative')).toBe(
        reasoningInstructions([dir], 'fulfilled', today),
      );
    });

    it('rejects law claims and absence claims in an inquiry text', () => {
      const ok = 'Regeringen tillsatte i maj 2023 en utredning om X.';
      expect(reasoningProblems(ok, [], false, undefined, true)).toEqual([]);
      // Saying what the inquiry was asked to propose is fine.
      expect(
        reasoningProblems(
          `${ok} Den ska föreslå författningsändringar i lagen (2022:700).`,
          [],
          false,
          undefined,
          true,
        ),
      ).toEqual([]);
      for (const bad of [
        'Utredningen ledde till en ny lag.',
        'Lagen har beslutats av riksdagen.',
        'Riksdagen har beslutat om förslaget.',
        'Frågan om Y nämns inte i direktivet.',
        'Uppdraget saknar delen om Y.',
        'Utredningen trädde i kraft i juni 2023.',
      ]) {
        expect(reasoningProblems(`${ok} ${bad}`, [], false, undefined, true), bad).not.toEqual([]);
      }
    });

    // hemsida-qgc: PR #226 review caught the writer claiming "the inquiry appointed by the linked
    // directive delivered the linked SOU" when that is only sometimes true — a real example is
    // val2022-m-utreda-straffmyndighetsalder-ungdomsfangelse, whose SOU 2023:44 actually comes from
    // Dir. 2021:99, not the Dir. 2023:112 linked to that promise. The writer has no cross-reference
    // data to tell the two cases apart (reasoningJobFlags always reports `souVerifiedFromDir: false`
    // until such verification exists), so the default must be the safe one: never credit a betänkande
    // to "the" directive's inquiry unless a caller explicitly marks the link verified.
    describe('crediting a betänkande (SOU) to the directive’s inquiry (hemsida-qgc)', () => {
      it('rejects the causal claim by default (the not-actually-linked case)', () => {
        // The exact framing PR #226 had to hand-pin away: real-world wording for the
        // val2022-m-utreda-straffmyndighetsalder-ungdomsfangelse case, where SOU 2023:44 is from a
        // different, earlier directive (Dir. 2021:99) than the one linked to the promise
        // (Dir. 2023:112).
        const unverified =
          'Regeringen tillsatte i juli 2023 en utredning om X genom ett direktiv. Utredningen lämnade sitt betänkande i november 2023.';
        expect(reasoningProblems(unverified, [], false, undefined, true)).toContain(
          'credits the betänkande (SOU) to the directive’s inquiry without a verified link',
        );
        // Other phrasings of the same causal claim are rejected too.
        for (const bad of [
          'Utredningen har lämnat sitt betänkande i november 2023.',
          'Utredningen överlämnade sitt betänkande i november 2023.',
        ]) {
          expect(
            reasoningProblems(
              `Regeringen tillsatte i juli 2023 en utredning om X. ${bad}`,
              [],
              false,
              undefined,
              true,
            ),
            bad,
          ).not.toEqual([]);
        }
        // The safe framing this bead's instructions now ask for — an indefinite, unattributed
        // event — is accepted.
        const safe =
          'Regeringen tillsatte i juli 2023 en utredning om X genom ett direktiv. En statlig utredning lämnade i november 2023 ett betänkande om samma ämne.';
        expect(reasoningProblems(safe, [], false, undefined, true)).toEqual([]);
      });

      it('accepts the causal claim once a caller marks the link verified (the genuinely-linked case)', () => {
        const linked =
          'Regeringen tillsatte i juli 2023 en utredning om X genom ett direktiv. Utredningen lämnade sitt betänkande i november 2023.';
        expect(reasoningProblems(linked, [], false, undefined, true, false, true)).toEqual([]);
      });

      it('reasoningJobFlags always reports the link as unverified (no cross-reference data exists yet)', () => {
        const dirItem: ReasoningItem = { ...dir, kind: 'dir' };
        const flags = reasoningJobFlags(
          { source: { id: 'tidoavtalet' }, type: 'inquiry' },
          'fulfilled',
          [dirItem],
        );
        expect(flags.souVerifiedFromDir).toBe(false);
      });

      // PR #376 review: the original regex missed two real phrasings, both live in committed data,
      // because `\bbetänkande` requires a space immediately before the noun and `har\s+lämnat`
      // requires no word between the auxiliary and the main verb.
      it('catches a compound "delbetänkande"/"slutbetänkande" (live in tido-utred-omvandling-befintliga-permanenta-uppehallstillstand)', () => {
        const text =
          'Regeringen tillsatte i juli 2023 en utredning om X genom ett direktiv. Utredningen lämnade ett delbetänkande i november 2023.';
        expect(reasoningProblems(text, [], false, undefined, true)).toContain(
          'credits the betänkande (SOU) to the directive’s inquiry without a verified link',
        );
      });

      it('catches "har [adverb] lämnat" with a word between the auxiliary and the verb (live in tido-utredning-forenkla-miljotillstandsprovning)', () => {
        const text =
          'Regeringen tillsatte i juli 2023 en utredning om X genom ett direktiv. Utredningen har därefter lämnat sitt betänkande i november 2023.';
        expect(reasoningProblems(text, [], false, undefined, true)).toContain(
          'credits the betänkande (SOU) to the directive’s inquiry without a verified link',
        );
      });

      it('the hand-pinned text for val2022-m-utreda-straffmyndighetsalder-ungdomsfangelse already passes (it omits the SOU rather than crediting it)', () => {
        // Loaded from the real tools/reasoning-pins.json (not copied inline) so this test still
        // catches a regression if that pin's text is ever edited: it names the directive but never
        // mentions the SOU at all, which is the other safe option this bead's fix allows
        // ("omit the causal claim about the SOU's origin entirely").
        const pins = JSON.parse(
          readFileSync(resolve(import.meta.dirname, '..', 'reasoning-pins.json'), 'utf8'),
        );
        const pinned = pins['val2022-m-utreda-straffmyndighetsalder-ungdomsfangelse'].reasoning;
        expect(reasoningProblems(pinned, [], false, undefined, true)).toEqual([]);
      });
    });
  });

  it('treats only government agreement sources as non-manifesto', () => {
    const manifesto = (id: string) =>
      reasoningJobFlags({ source: { id }, type: 'law' }, 'in_progress', []).manifesto;
    expect(manifesto('tidoavtalet')).toBe(false);
    expect(manifesto('samarbetsregeringen-2026')).toBe(false);
    expect(manifesto('valmanifest-2022-l')).toBe(true);
    expect(manifesto('valmanifest-2026-s')).toBe(true);
    expect(manifesto('kd-almedalen-2024')).toBe(true);
    expect(
      reasoningJobFlags({ source: { id: 'x' }, type: 'law' }, 'in_progress', [], new Set(['x']))
        .manifesto,
    ).toBe(false);
  });

  it('bans absence claims, even when a law note lists what the law lacks', () => {
    const ok = 'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav.';
    for (const bad of [
      'Utbildning av personal nämns inte i dokumenten.',
      'Egna ungdomsfängelser nämns inte.',
      'En fast avgift tas inte upp särskilt i dokumenten.',
      'Ikraftträdandet framgår inte.',
      'Det som saknas är en översyn.',
      'Dokumenten saknar förslag om avgift.',
      'Det finns inget om avgift.',
      'Lagen täcker våld och hot men inte blåljussabotage.',
      'Dokumenten täcker bara den delen, inte översynen.',
      'Förslaget gäller inte ledarskap.',
      'Dokumenten visar inte att uppdraget utökas.',
      'Utredningen föreslår ingen sådan regel.',
      'Frågan behandlas varken i förslaget eller i beslutet.',
      'Utredningen föreslog ingen sådan regel.',
      'Propositionen innehöll inga regler om detta.',
    ]) {
      expect(reasoningProblems(`${ok} ${bad}`, []), bad).toContain('makes an absence claim');
    }
    expect(reasoningProblems(ok, [])).toEqual([]);
    for (const fine of [
      'Dokumenten visar förslag, inget beslut.',
      'Dokumenten täcker bara en del av löftet.',
      'Lagen gäller bara vissa grupper.',
    ])
      expect(absenceSentences(fine), fine).toEqual([]);
    expect(absenceSentences(`${ok} Avgiften nämns inte.`)).toEqual(['Avgiften nämns inte.']);
    const law = { ...item, kind: 'sfs', relevance: 'partial' as const, note: 'Ingen maxtid.' };
    expect(reasoningInstructions([law], 'partially_fulfilled')).toContain(
      'Skriv aldrig vad som saknas',
    );
    expect(reasoningInstructions([law], 'partially_fulfilled')).not.toContain(
      'enligt underlaget saknas i lagen',
    );
  });
});

describe('absence claims about what is not set (hemsida-h6wq)', () => {
  it.each([
    'Ingen lägstanivå på 15 timmar är satt.',
    'Något timkrav för den obligatoriska förskolan är inte fastställt.',
    'Skyldigheten saknar lag i kraft.',
    'Någon gräns har inte satts.',
    'Lagen sätter inget golv för antalet timmar.',
    'Något krav fastställs inte.',
    'Delen om resurssvaga områden saknar egen post.',
    'Texten visar ingen garanterad minsta omfattning.',
    'Dokumentet anger inget belopp.',
    'Det finns ingen antagen lag.',
    'Dokumenten visar ingen författning om en förstärkt bonus.',
    'Förslaget saknar krav på språk.',
    'Förslaget, som saknar regler om sanktioner, gäller bara skolor.',
    'Direktivet är ett uppdrag som saknar krav på språkkunskaper.',
    'Dokumenten visar ingen lag eller finansiering för satsningen.',
    'Dokumenten visar ingen lag eller något anslag.',
    'Dokumenten visar ingen ändrad lag eller några pengar till kommunerna.',
    'Något timkrav är ännu inte fastställt.',
  ])('rejects "%s"', (sentence) => {
    expect(absenceSentences(sentence)).toEqual([sentence]);
    expect(reasoningProblems(sentence, [])).toContain('makes an absence claim');
  });

  it.each([
    'Riksdagen satte en lägsta nivå på 15 timmar.',
    'Nivån är fastställd i lagen.',
    'Förslaget gäller personer som saknar lagligt stöd för att vistas i Sverige.',
    'Barn som saknar svenska ska erbjudas förskola.',
    'Dokumenten visar förslag, inget beslut.',
    'Dokumenten visar ingen kopplad författning.',
    'Dokumenten visar ingen författning kopplad till löftet.',
    'Dokumenten visar ingen författning.',
    'Det visar ingen ändrad lag eller något beslut om nya regler.',
    'Dokumenten visar förslag men dokumenten visar ingen antagen lag.',
    'Dokumenten visar ingen antagen eller ändrad lag.',
    'Lagen inför inte bara skärpta straff utan också nya brott.',
    'Förslaget anger inte bara ett tak utan också ett golv.',
    'Riksdagen ställer sig inte bakom motionen.',
    'Personer som saknar krav på visum omfattas.',
    'Den nya lagen är inte bara reglerad i brottsbalken.',
    'Det motverkar löftet genom att förorda att inget sådant krav införs.',
    'Förslagen skärper befintliga brott men ett särskilt hedersbrott är ännu inte infört.',
  ])('allows "%s"', (sentence) => {
    expect(absenceSentences(sentence)).toEqual([]);
  });
});

describe('pins', () => {
  const promise = { title: 'T', description: 'D' };
  const sfs: ReasoningItem = { ...item, kind: 'sfs', relevance: 'partial', note: 'gap list' };

  it('hashes the evidence but not law notes', () => {
    const base = pinEvidenceHash(promise, [item, sfs]);
    expect(pinEvidenceHash(promise, [item, { ...sfs, note: 'another gap list' }])).toBe(base);
    expect(pinEvidenceHash(promise, [item, { ...sfs, relevance: 'full' }])).not.toBe(base);
    expect(pinEvidenceHash(promise, [item])).not.toBe(base);
    expect(pinEvidenceHash({ ...promise, title: 'U' }, [item, sfs])).not.toBe(base);
    expect(pinEvidenceHash(promise, [{ ...item, note: 'x' }, sfs])).not.toBe(base);
  });

  it('re-keys only when the evidence hash proves nothing but the instructions changed', () => {
    const pin = { key: 'k1', reasoning: 'r', evidence: 'h1' };
    expect(pinStatus(pin, { key: 'k1', evidence: 'h1' })).toBe('fresh');
    expect(pinStatus(pin, { key: 'k2', evidence: 'h1' })).toBe('rekey');
    expect(pinStatus(pin, { key: 'k2', evidence: 'h2' })).toBe('stale');
    // No stored hash: cannot prove the evidence is unchanged.
    expect(pinStatus({ key: 'k1', reasoning: 'r' }, { key: 'k2', evidence: 'h1' })).toBe('stale');
  });
});

describe('api judge and budget guard (hemsida-4np.21.6)', () => {
  const okText = 'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav.';

  it('the claude judge refuses an API key, exactly as before', () => {
    expect(() => createReasoningJudge('claude', 'm', { ANTHROPIC_API_KEY: 'k' })).toThrow(
      /subscription login/,
    );
    expect(() => createReasoningJudge('claude', 'm', {})).not.toThrow();
  });

  it('the api judge needs the ci-api-billing gate, fails before any request could be sent', () => {
    expect(() => createReasoningJudge('api', 'm', {})).toThrow(/--ci-api-billing/);
    expect(() =>
      createReasoningJudge(
        'api',
        'm',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: false },
      ),
    ).toThrow(/--ci-api-billing/);
    expect(
      createReasoningJudge(
        'api',
        'claude-sonnet-5-5',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: true },
      ).kind,
    ).toBe('api');
  });

  it('the api judge fails fast on an unpriced model, before any request is sent', () => {
    expect(() =>
      createReasoningJudge(
        'api',
        'sonnet',
        { ANTHROPIC_API_KEY: 'k', BRUTNA_CI_API_BILLING: '1', GITHUB_ACTIONS: 'true' },
        { ciApiBilling: true },
      ),
    ).toThrow(/no price table entry/);
  });

  it('the cache key includes the judge kind, so api and subscription texts never mix', () => {
    expect(reasoningKey('api', 'm', 'p')).not.toBe(reasoningKey('claude', 'm', 'p'));
  });

  it('parses a forced tool-call response and reports real cost from usage', () => {
    const r = parseApiReasoning(
      {
        content: [
          { type: 'text' },
          { type: 'tool_use', name: 'reasoning', input: { reasoning: okText } },
        ],
        usage: {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5,
        },
      },
      'claude-sonnet-5-5',
    );
    expect(r.reasoning).toBe(okText);
    // $2/$10 per MTok input/output, cache read 10%, cache write 125% of input.
    expect(r.cost_usd).toBeCloseTo((100 * 2 + 50 * 10 + 10 * 0.2 + 5 * 2.5) / 1e6);
  });

  it('rejects a malformed api response as InvalidReasoningOutput', () => {
    expect(() =>
      parseApiReasoning(
        {
          content: [{ type: 'tool_use', name: 'reasoning', input: { reasoning: 'x' } }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        'claude-sonnet-5-5',
      ),
    ).toThrow(InvalidReasoningOutput);
  });

  it('raises a clear InvalidReasoningOutput when the model replies without calling the reasoning tool (tool_choice is auto)', () => {
    expect(() =>
      parseApiReasoning(
        { content: [], usage: { input_tokens: 1, output_tokens: 1 } },
        'claude-sonnet-5-5',
      ),
    ).toThrow(/did not call the `reasoning` tool/);
    expect(() =>
      parseApiReasoning(
        {
          content: [{ type: 'text' }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
        'claude-sonnet-5-5',
      ),
    ).toThrow(InvalidReasoningOutput);
  });

  it('createApiReasoningJudge uses a stubbed client: same validator, real cost from usage', async () => {
    const create = async () => ({
      content: [{ type: 'tool_use', name: 'reasoning', input: { reasoning: okText } }],
      usage: {
        input_tokens: 10,
        output_tokens: 5,
        cache_read_input_tokens: 0,
        cache_creation_input_tokens: 0,
      },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiReasoningJudge('claude-haiku-5-5', stub);
    expect(judge.kind).toBe('api');
    const res = await judge.write('prompt', 'instructions');
    expect(res.reasoning).toBe(okText);
    expect(res.cost_usd).toBeCloseTo((10 * 0.1 + 5 * 0.5) / 1e6);
  });

  it('createApiReasoningJudge uses tool_choice auto with a strict tool and instructs the model to always call it', async () => {
    let capturedRequest: Record<string, unknown> | undefined;
    const create = async (req: Record<string, unknown>) => {
      capturedRequest = req;
      return {
        content: [{ type: 'tool_use', name: 'reasoning', input: { reasoning: okText } }],
        usage: { input_tokens: 1, output_tokens: 1 },
      };
    };
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiReasoningJudge('claude-haiku-5-5', stub);
    await judge.write('prompt', 'instructions');
    expect(capturedRequest?.tool_choice).toEqual({ type: 'auto' });
    const tools = capturedRequest?.tools as Array<{ name: string; strict?: boolean }>;
    expect(tools[0]?.strict).toBe(true);
    expect(capturedRequest?.system).toMatch(/always call/i);
  });

  it('createApiReasoningJudge raises a clear error when the model does not call the reasoning tool', async () => {
    const create = async () => ({
      content: [{ type: 'text', text: 'I am not calling a tool.' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    const stub = { messages: { create } } as unknown as import('@anthropic-ai/sdk').default;
    const judge = createApiReasoningJudge('claude-haiku-5-5', stub);
    await expect(judge.write('prompt', 'instructions')).rejects.toThrow(
      /did not call the `reasoning` tool/,
    );
  });

  it('reasoningKey keeps the exact pre-hemsida-4np.21.6 formula for the claude kind, so existing cache entries and pins stay valid', () => {
    const model = 'claude-sonnet-5-5';
    const prompt = 'p';
    // No absence-ban marker, so templateVersion resolves to the plain REASONING_TEMPLATE_VERSION.
    const instructions = 'plain instructions text';
    const expected = createHash('sha256')
      .update(JSON.stringify([model, REASONING_TEMPLATE_VERSION, instructions, prompt]))
      .digest('hex');
    expect(reasoningKey('claude', model, prompt, instructions)).toBe(expected);
    // Same real instructions used elsewhere in this file: the kind-aware formula still matches the
    // old one for `claude`, whichever template version they resolve to.
    const real = reasoningInstructions([item]);
    const expectedReal = createHash('sha256')
      .update(JSON.stringify([model, 'v12', real, prompt]))
      .digest('hex');
    expect(reasoningKey('claude', model, prompt, real)).toBe(expectedReal);
  });

  const job = (key: string, model = 'test-model-not-in-price-table'): ReasoningJob => ({
    key,
    model,
    prompt:
      'Löfte: T\nD\n\nDokument:\n1. proposition, 2026-03-17: "X". Täcker hela löftet. Anteckning: ',
    instructions: reasoningInstructions([item]),
    designations: [],
    lawInForce: false,
    inquiry: false,
    nonLegislative: false,
  });

  it('runs the existing validator/retry logic through a stubbed api judge and caches on success', async () => {
    const cached = new Map<string, string>();
    let calls = 0;
    const judge = {
      kind: 'api',
      write: async () => {
        calls++;
        return { reasoning: okText, cost_usd: 0.01 };
      },
    };
    const summary = await runReasoningJobs([job('a')], {
      judge,
      writeCache: (k, r) => cached.set(k, r),
    });
    expect(summary.status).toBe('complete');
    expect(summary.sent).toBe(1);
    expect(summary.cost_usd).toBeCloseTo(0.01);
    expect(calls).toBe(1);
    expect(cached.get('a')).toBe(okText);
  });

  it('retries a rejected text up to 4 times through the real validator, then gives up', async () => {
    let calls = 0;
    const judge = {
      kind: 'api',
      write: async () => {
        calls++;
        // Names a designation: reasoningProblems always rejects this.
        return { reasoning: `${okText} Se SOU 2024:1.`, cost_usd: 0.01 };
      },
    };
    const summary = await runReasoningJobs([job('a')], {
      judge,
      writeCache: () => {
        throw new Error('must not cache a rejected text');
      },
    });
    expect(calls).toBe(4);
    expect(summary.sent).toBe(0);
    expect(summary.skipped).toBe(1);
    expect(summary.status).toBe('incomplete');
  });

  it("isolates one job's hard error: logs it, counts it skipped, but keeps running the others", async () => {
    const cached = new Map<string, string>();
    let boomCalls = 0;
    const judge = {
      kind: 'api',
      write: async (prompt: string) => {
        if (prompt.includes('BOOM')) {
          boomCalls++;
          throw new Error('network error');
        }
        return { reasoning: okText, cost_usd: 0.01 };
      },
    };
    const boom: ReasoningJob = { ...job('b'), prompt: 'BOOM' };
    const summary = await runReasoningJobs([job('a'), boom, job('c')], {
      judge,
      writeCache: (k, r) => cached.set(k, r),
    });
    // The errored job is skipped after a SINGLE failed attempt (a hard error, unlike a rejected
    // text, is not retried) — if this ever regressed to retrying it 4 times, boomCalls would catch it.
    expect(boomCalls).toBe(1);
    expect(summary.sent).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.status).toBe('incomplete');
    expect(cached.get('a')).toBe(okText);
    expect(cached.get('c')).toBe(okText);
    expect(cached.has('b')).toBe(false);
  });

  it('checks the budget before every attempt, including retries of the same job', async () => {
    // Always rejected by the validator (names a designation), forcing a retry every time; each
    // attempt's real cost equals the job's own pre-send estimate, so a cap that fits one attempt
    // plus one more estimate (but not two full attempts) must stop before the second is sent.
    const a = job('a');
    const estimate = estimateReasoningCostUsd(a.model, a.prompt, a.instructions);
    let calls = 0;
    const judge = {
      kind: 'api',
      write: async () => {
        calls++;
        return { reasoning: `${okText} Se SOU 2024:1.`, cost_usd: estimate };
      },
    };
    const summary = await runReasoningJobs([a], {
      judge,
      maxCostUsd: estimate * 1.9,
      writeCache: () => {
        throw new Error('must not cache a rejected text');
      },
    });
    expect(calls).toBe(1);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.cost_usd).toBeCloseTo(estimate);
  });

  it('counts the real cost of a billed-but-invalid response against --max-cost, so an always-invalid judge cannot call forever for free', async () => {
    // Regression for the gap the reviewer found: parseApiReasoning throws InvalidReasoningOutput
    // before earlier code computed cost, so a judge that never returns a valid tool call was free
    // from the budget guard's perspective and could run unboundedly.
    const a = job('a');
    const estimate = estimateReasoningCostUsd(a.model, a.prompt, a.instructions);
    let calls = 0;
    const judge = {
      kind: 'api',
      write: async () => {
        calls++;
        // Always invalid output, but still billed for its (real) usage, like a truncated tool call.
        throw new InvalidReasoningOutput('api: no valid reasoning text', estimate);
      },
    };
    const summary = await runReasoningJobs([a], {
      judge,
      maxCostUsd: estimate * 2.5, // room for 2 billed-but-invalid attempts, not 3
      writeCache: () => {
        throw new Error('must not cache anything');
      },
    });
    expect(calls).toBe(2);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.cost_usd).toBeCloseTo(estimate * 2);
  });

  it('accumulates spend from real usage and stops exactly at --max-cost, never sending the (N+1)th request', async () => {
    let calls = 0;
    const spends: number[] = [];
    const judge = {
      kind: 'api',
      write: async () => {
        calls++;
        return { reasoning: okText, cost_usd: 1 };
      },
    };
    const summary = await runReasoningJobs([job('a'), job('b'), job('c')], {
      judge,
      concurrency: 1,
      maxCostUsd: 2,
      writeCache: () => {},
      onSpend: (c) => spends.push(c),
    });
    // a and b are sent (cost $1 each, exactly the $2 cap); c's request never fires.
    expect(calls).toBe(2);
    expect(summary.sent).toBe(2);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.error).toMatch(/budget_exceeded/);
    expect(spends).toEqual([1, 2]);
  });

  it('--max-cost also bounds the claude judge (no real per-call cost): the pre-send estimate stands in as spend', async () => {
    let calls = 0;
    const judge = {
      kind: 'claude',
      write: async () => {
        calls++;
        return { reasoning: okText }; // no cost_usd: the subscription login has no per-token bill
      },
    };
    const jobs = [job('a'), job('b'), job('c')];
    const estimate = estimateReasoningCostUsd(
      jobs[0]!.model,
      jobs[0]!.prompt,
      jobs[0]!.instructions,
    );
    const summary = await runReasoningJobs(jobs, {
      judge,
      concurrency: 1,
      maxCostUsd: estimate * 2.5, // room for two jobs' estimates, not a third
      writeCache: () => {},
    });
    expect(calls).toBe(2);
    expect(summary.status).toBe('budget_exceeded');
    expect(summary.cost_usd).toBeCloseTo(estimate * 2);
  });

  it('a second invocation sends zero requests for jobs already written to the cache, using the real production filter', async () => {
    // Simulates an interruption: a run that only got through job 'a' before the process died (job
    // 'b' never got a response), then a rerun. The filter is `isReasoningCached`, the exact function
    // tools/write-reasoning.ts uses to decide what still needs a request — not a reimplementation.
    const cache = new Map<string, string>();
    let calls = 0;
    const flaky = {
      kind: 'api',
      write: async (prompt: string) => {
        calls++;
        if (prompt.includes('CRASH')) throw new Error('process died mid-request');
        return { reasoning: okText, cost_usd: 0.01 };
      },
    };
    const a = job('a');
    const crashing: ReasoningJob = { ...job('b'), prompt: 'CRASH' };
    const cachedTextOf = (j: ReasoningJob) => cache.get(j.key);
    const uncachedOf = (all: readonly ReasoningJob[]) =>
      all.filter((j) => !isReasoningCached(cachedTextOf(j), j));

    // First invocation: 'a' succeeds and is cached; 'b' "crashes" (its request errors, nothing cached).
    await runReasoningJobs(uncachedOf([a, crashing]), {
      judge: flaky,
      writeCache: (k, r) => cache.set(k, r),
    });
    // a: 1 call, succeeds. b (crashing): 1 call, a hard error is not retried (unlike a rejected
    // text), so the job is skipped after its single failed attempt and stays uncached.
    expect(calls).toBe(2);
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);

    // Rerun with a judge that would now succeed for 'b' too: only 'b' is sent, 'a' sends nothing.
    calls = 0;
    const recovered = {
      kind: 'api',
      write: async () => {
        calls++;
        return { reasoning: okText, cost_usd: 0.01 };
      },
    };
    const b = job('b');
    const rerunJobs = uncachedOf([a, b]);
    expect(rerunJobs.map((j) => j.key)).toEqual(['b']);
    await runReasoningJobs(rerunJobs, {
      judge: recovered,
      writeCache: (k, r) => cache.set(k, r),
    });
    expect(calls).toBe(1);
    expect(cache.get('a')).toBe(okText);
    expect(cache.get('b')).toBe(okText);
  });

  it('estimateReasoningCostUsd assumes the full max_tokens worth of output, not a short-output guess (hemsida-8b2j)', () => {
    const a = job('a');
    // Exact expected value for the fallback $3/$15-per-MTok pricing (a.model is unpriced), rather
    // than only a lower bound: catches both a regression to a smaller output-token count AND any
    // change to the 1.5x safety buffer or the input-token formula.
    const expected =
      1.5 *
      (((a.prompt.length + a.instructions.length) / 3) * (3 / 1e6) +
        REASONING_MAX_OUTPUT_TOKENS * (15 / 1e6));
    expect(estimateReasoningCostUsd(a.model, a.prompt, a.instructions)).toBeCloseTo(expected, 10);
  });

  it(
    'under concurrency, several truncated (max_tokens) responses in flight at once still cannot push ' +
      'real spend past --max-cost (hemsida-8b2j; the motivating probe: concurrency 4, $0.10 cap, ' +
      '$0.1299 actually spent over 8 calls)',
    async () => {
      const a = job('a');
      // Deliberately computed WITHOUT calling `estimateReasoningCostUsd` (the function under test):
      // this is what a real truncated (max_tokens) API response actually costs — straight token
      // pricing at the fallback $3/$15-per-MTok rate, no safety buffer — independent of whatever the
      // estimate currently reserves. If the estimate under-reserves (e.g. the old 400-token guess),
      // this realistic cost exceeds what was reserved per in-flight job and the cap trips too late.
      const realisticTruncatedCost =
        ((a.prompt.length + a.instructions.length) / 3) * 3e-6 +
        REASONING_MAX_OUTPUT_TOKENS * 15e-6;
      const jobs = Array.from({ length: 8 }, (_, i) => job(`j${i}`));
      let calls = 0;
      let inFlight = 0;
      let maxObservedInFlight = 0;
      const judge = {
        kind: 'api',
        write: async () => {
          calls++;
          inFlight++;
          maxObservedInFlight = Math.max(maxObservedInFlight, inFlight);
          // Yield so all 4 concurrent workers actually overlap before any of them resolves.
          await new Promise((resolve) => setTimeout(resolve, 0));
          inFlight--;
          return { reasoning: okText, cost_usd: realisticTruncatedCost };
        },
      };
      // Room for a handful of realistic-cost truncated calls before the cap should trip.
      const cap = realisticTruncatedCost * 4.5;
      const summary = await runReasoningJobs(jobs, {
        judge,
        concurrency: 4,
        maxCostUsd: cap,
        writeCache: () => {},
      });
      // Confirms the 4 workers really did overlap (otherwise this wouldn't exercise concurrency).
      expect(maxObservedInFlight).toBeGreaterThan(1);
      expect(summary.status).toBe('budget_exceeded');
      // Three reservations fit under 4.5 realistic costs; the fourth worker never sends.
      expect(calls).toBe(3);
      expect(summary.cost_usd).toBeLessThanOrEqual(cap);
    },
  );
});

// Recovery (hemsida-4np.21.9): an interrupted write-reasoning run is picked up by the next
// invocation without re-writing, from a REAL disk cache dir (write-reasoning.ts itself reads/writes
// tools/out/reasoning-cache/<key>.json; `isReasoningCached` is the single source of "does this job
// still need a request" the CLI and this test both use, per its own doc comment).
describe('recovery (hemsida-4np.21.9)', () => {
  const okText = 'Regeringen lade i mars 2026 fram ett förslag om aktivitetskrav.';
  const dirs: string[] = [];
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

  const job = (key: string): ReasoningJob => ({
    key,
    model: 'test-model-not-in-price-table',
    prompt: `Löfte: T\nD\n\nDokument:\n1. proposition, 2026-03-17: "X". Täcker hela löftet (${key}). Anteckning: `,
    instructions: reasoningInstructions([item]),
    designations: [],
    lawInForce: false,
    inquiry: false,
    nonLegislative: false,
  });

  it('two invocations sharing a disk cache dir: one job errors, the next sends only that job', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'write-reasoning-recovery-'));
    dirs.push(dir);
    const cachePath = (k: string) => resolve(dir, `${k}.json`);
    const cachedTextAt = (k: string): string | undefined =>
      existsSync(cachePath(k))
        ? reasoningSchema.parse(JSON.parse(readFileSync(cachePath(k), 'utf8'))).reasoning
        : undefined;
    const writeCacheAt = (k: string, reasoning: string): void => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(cachePath(k), JSON.stringify({ reasoning }));
    };
    const uncachedOf = (all: readonly ReasoningJob[]) =>
      all.filter((j) => !isReasoningCached(cachedTextAt(j.key), j));

    const a = job('a');
    const b = job('b');
    const crashing: ReasoningJob = { ...b, prompt: 'CRASH' };
    let calls = 0;
    const flaky = {
      kind: 'api',
      write: async (prompt: string) => {
        calls++;
        if (prompt === 'CRASH') throw new Error('network error');
        return { reasoning: okText, cost_usd: 0.01 };
      },
    };

    // First invocation: 'a' succeeds and is written to the disk cache; 'b' errors and stays
    // uncached — the run as a whole is `incomplete` (hemsida-4np.21.9's exit-code/annotation
    // logic treats that the same as `failed`: no commit, no PR, non-zero exit).
    const s1 = await runReasoningJobs(uncachedOf([a, crashing]), {
      judge: flaky,
      writeCache: writeCacheAt,
    });
    expect(s1.status).toBe('incomplete');
    expect(calls).toBe(2);
    expect(cachedTextAt('a')).toBe(okText);
    expect(cachedTextAt('b')).toBeUndefined();

    // Second invocation: a fresh judge (standing in for a new workflow run), SAME disk cache dir
    // (restored by actions/cache). Only the still-missing job is sent; 'a' costs nothing.
    calls = 0;
    const recovered = {
      kind: 'api',
      write: async () => {
        calls++;
        return { reasoning: okText, cost_usd: 0.01 };
      },
    };
    const rerunJobs = uncachedOf([a, b]);
    expect(rerunJobs.map((j) => j.key)).toEqual(['b']);
    const s2 = await runReasoningJobs(rerunJobs, { judge: recovered, writeCache: writeCacheAt });
    expect(s2.status).toBe('complete');
    expect(s2.sent).toBe(1);
    expect(calls).toBe(1);
    expect(cachedTextAt('a')).toBe(okText);
    expect(cachedTextAt('b')).toBe(okText);
  });

  it('two invocations sharing a disk cache dir: capped after N of M jobs, the next sends exactly M-N', async () => {
    const dir = mkdtempSync(resolve(tmpdir(), 'write-reasoning-recovery-cap-'));
    dirs.push(dir);
    const cachePath = (k: string) => resolve(dir, `${k}.json`);
    const cachedTextAt = (k: string): string | undefined =>
      existsSync(cachePath(k))
        ? reasoningSchema.parse(JSON.parse(readFileSync(cachePath(k), 'utf8'))).reasoning
        : undefined;
    const writeCacheAt = (k: string, reasoning: string): void => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(cachePath(k), JSON.stringify({ reasoning }));
    };
    const uncachedOf = (all: readonly ReasoningJob[]) =>
      all.filter((j) => !isReasoningCached(cachedTextAt(j.key), j));

    // Equal-length keys ('n1'/'n2'/'n3') keep every job's prompt the same length, so
    // estimateReasoningCostUsd (the budget guard's pre-send estimate) is identical for all three —
    // and the judge below reports that SAME estimate back as its real cost_usd, so the guard's
    // running total is exact, not approximate, making the cap arithmetic below exact too.
    const jobs = [job('n1'), job('n2'), job('n3')];
    const estimate = (j: ReasoningJob) =>
      estimateReasoningCostUsd(j.model, j.prompt, j.instructions);
    const [e1, e2, e3] = jobs.map(estimate);
    // Stops after sending 2 of 3: the cap sits exactly between the running total after 2 sends
    // (e1 + e2) and what sending the 3rd would cost (+ e3).
    const cap = e1! + e2! + e3! / 2;
    let calls = 0;
    const judge = {
      kind: 'api',
      write: async (prompt: string) => {
        calls++;
        const j = jobs.find((j) => j.prompt === prompt)!;
        return { reasoning: okText, cost_usd: estimate(j) };
      },
    };

    const s1 = await runReasoningJobs(uncachedOf(jobs), {
      judge,
      writeCache: writeCacheAt,
      maxCostUsd: cap,
      concurrency: 1,
    });
    expect(s1.status).toBe('budget_exceeded');
    expect(s1.sent).toBe(2);
    expect(calls).toBe(2);
    expect(cachedTextAt('n1')).toBe(okText);
    expect(cachedTextAt('n2')).toBe(okText);
    expect(cachedTextAt('n3')).toBeUndefined();

    // Second invocation: a fresh judge (standing in for a new workflow run), SAME disk cache dir,
    // ample budget. Only the still-missing job is sent; the 2 already-written ones cost nothing.
    calls = 0;
    const rerunJobs = uncachedOf(jobs);
    expect(rerunJobs.map((j) => j.key)).toEqual(['n3']);
    const s2 = await runReasoningJobs(rerunJobs, {
      judge,
      writeCache: writeCacheAt,
      maxCostUsd: 1000,
      concurrency: 1,
    });
    expect(s2.status).toBe('complete');
    expect(s2.sent).toBe(1); // exactly M-N: the 2 already-written jobs cost 0 new requests.
    expect(calls).toBe(1);
    expect(cachedTextAt('n3')).toBe(okText);
  });

  it('reasoningKey has no run-name parameter at all, so it cannot fold a run name into the cache key', () => {
    // reasoningKey(kind, model, prompt, instructions = REASONING_INSTRUCTIONS) takes exactly these
    // 4 inputs (`.length` is 3 because `instructions` has a default) — there is no extra slot for a
    // run name/id to ever leak into, unlike a hypothetical reasoningKey(..., runName). The
    // determinism check below is real coverage because of that arity: it is only safe to assert
    // "always the same key" BECAUSE there is nothing else the call could vary by.
    expect(reasoningKey.length).toBe(3);
    const prompt = 'Löfte: T\nD\n\nDokument:\n1. proposition, 2026-03-17: "X".';
    const instructions = reasoningInstructions([item]);
    expect(reasoningKey('api', 'm', prompt, instructions)).toBe(
      reasoningKey('api', 'm', prompt, instructions),
    );
  });
});

describe('writing rules (hemsida-4hqz, hemsida-ol3f)', () => {
  const item = {
    kind: 'prop',
    date: '2026-12-21',
    title: 'Extra ändringsbudget',
    note: 'Lowers the tax from 36.2 to 36.0 öre/kWh, the 2026 level.',
    relevance: 'partial',
  } as const;
  const law = { ...item, kind: 'sfs', relevance: 'full' as const, date: '2026-01-01' };
  const dir = { ...item, kind: 'dir' as const, relevance: 'full' as const };

  it('carries the level-change rule and the swedish-copy hard rules on every prompt variant', () => {
    const variants = [
      reasoningInstructions([item]),
      reasoningInstructions([item], 'in_progress', '2026-12-26', 'budget', true),
      reasoningInstructions([item], 'in_progress', '2026-12-26', 'legislative', true),
      reasoningInstructions([item, law], 'fulfilled', '2026-12-26'),
      reasoningInstructions([dir], 'fulfilled', '2026-12-26', 'inquiry'),
      reasoningInstructions([item], 'in_progress', '2026-12-26', undefined, false, '2026-12-01'),
      submissionReasoningInstructions([item]),
    ];
    for (const v of variants) {
      expect(v).toContain(LEVEL_CHANGE_RULE);
      expect(v).toContain(SWEDISH_COPY_RULES);
    }
    expect(LEVEL_CHANGE_RULE).toContain('från 36,2 till 36,0');
    expect(LEVEL_CHANGE_RULE).toContain('men med decimalkomma');
    expect(SWEDISH_COPY_RULES).toMatch(/Börja aldrig en mening med en siffra/);
  });

  it('keys the writing rules like the rest of the instructions', () => {
    for (const kind of ['claude', 'api']) {
      const full = reasoningInstructions([item, law], 'fulfilled', '2026-12-26');
      expect(reasoningKey(kind, 'm', 'p', full)).not.toBe(
        reasoningKey(kind, 'm', 'p', full.replace(REASONING_WRITING_RULES, '')),
      );
    }
    // The rest of the instructions still changes the key.
    expect(reasoningKey('claude', 'm', 'p', reasoningInstructions([item]))).not.toBe(
      reasoningKey('claude', 'm', 'p', reasoningInstructions([item, law], 'fulfilled')),
    );
  });
});

describe('zero net change since the promise (hemsida-k75u)', () => {
  it('gives the writer the date the promise was made only when it is known', () => {
    const item = {
      kind: 'prop',
      date: '2026-12-21',
      title: 'Extra ändringsbudget',
      note: 'Lowers the tax from 36.2 to 36.0 öre/kWh, the 2026 level.',
      relevance: 'partial',
    } as const;
    expect(buildReasoningPrompt({ title: 'T', description: 'D' }, [item])).toMatch(
      /^Löfte: T\nD\n\nDokument:/,
    );
    expect(
      buildReasoningPrompt({ title: 'T', description: 'D', madeOn: '2026-07-03' }, [item]),
    ).toMatch(/^Löfte: T\nD\nLöftet gavs: 2026-07-03\n\nDokument:/);
  });

  it('asks the text to open with what was proposed, then the no-net-change fact', () => {
    expect(LEVEL_CHANGE_RULE).toContain('densamma som den som gällde när löftet gavs');
    expect(LEVEL_CHANGE_RULE).toContain(
      'Börja då texten med vad dokumentet föreslår eller beslutar och vilken nivå det ändrar till',
    );
    expect(LEVEL_CHANGE_RULE).toContain('Börja aldrig texten med vad dokumentet inte ändrar.');
    expect(LEVEL_CHANGE_RULE).not.toContain('ändrar inte elskatten');
    expect(REASONING_TEMPLATE_VERSION).toBe('v11');
  });

  it('excepts promises to stop a change or restore a level', () => {
    expect(LEVEL_CHANGE_RULE).toContain(
      'ett löfte om att stoppa, slopa eller inte genomföra en höjning eller sänkning',
    );
    expect(LEVEL_CHANGE_RULE).toContain('ett löfte om att återställa en tidigare nivå');
    expect(LEVEL_CHANGE_RULE).toContain('så skriv inte att förslaget inte räknas');
  });
});

describe('the decision date of a betänkande (hemsida-vq7f)', () => {
  const bet: ReasoningItem = {
    kind: 'bet',
    date: '2026-05-28',
    title: 'Ett betänkande',
    relevance: 'partial',
    stage: 'definitive',
    note: '',
  };
  const promise = { title: 'Löfte', description: 'Beskrivning' };
  const text = (month: string) => `Riksdagen beslutade i ${month} att införa ett stöd.`;
  const problems = (month: string, item: ReasoningItem) =>
    reasoningProblems(
      text(month),
      [],
      false,
      undefined,
      false,
      false,
      false,
      undefined,
      buildReasoningPrompt(promise, [item], '2026-12-27'),
    );

  it('gives the writer the decision date instead of the publication date', () => {
    const prompt = buildReasoningPrompt(promise, [{ ...bet, decided: '2026-06-15' }]);
    expect(prompt).toContain('riksdagen fattade beslut 2026-06-15');
    expect(prompt).not.toContain('2026-05-28');
    expect(buildReasoningPrompt(promise, [bet])).toContain(
      'publicerat 2026-05-28, datum för riksdagens beslut okänt',
    );
  });

  it('adds the date rule only when there is a betänkande', () => {
    expect(reasoningInstructions([bet])).toContain(BET_DATE_RULE);
    expect(reasoningInstructions([{ ...bet, kind: 'prop' }])).not.toContain(BET_DATE_RULE);
  });

  it('rejects the publication month, and any month when the date is unknown', () => {
    const rejected = 'states a Riksdag decision month that no known decision date supports';
    expect(problems('maj 2026', { ...bet, decided: '2026-06-15' })).toContain(rejected);
    expect(problems('juni 2026', { ...bet, decided: '2026-06-15' })).not.toContain(rejected);
    expect(problems('maj 2026', bet)).toContain(rejected);
  });
});
