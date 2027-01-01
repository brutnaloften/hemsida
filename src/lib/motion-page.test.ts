import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decisionSchema } from '@/schema/decision';
import { motionSchema } from '@/schema/motion';
import * as page from './motion-page';

const read = <T>(dir: string, parse: (v: unknown) => T): T[] =>
  readdirSync(dir).map((f) => parse(JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))));

const terms = ['2022-2026', '2026-2030'];
const decisions = page.byReport(
  terms.flatMap((t) => read(`src/data/${t}/decisions`, (v) => decisionSchema.parse(v))),
);
const motions = terms.flatMap((t) => read(`src/data/${t}/motions`, (v) => motionSchema.parse(v)));
const sverige = motions.find((m) => m.id === '2023-24-2761')!;

const withYrkanden = (chambers: (string | null)[], report: string | null = '2023/24:MJU5') => ({
  ...sverige,
  yrkanden: chambers.map((chamber, i) => ({
    number: String(i + 1),
    text: 'x',
    committee: chamber,
    chamber,
    report,
  })),
});

describe('the mockup motion', () => {
  it('has one answer for all five yrkanden', () => {
    expect(page.commonAnswer(sverige, decisions)).toBe('rejected');
    expect(page.answerSentence(sverige, decisions)).toBe('Riksdagen avslår alla fem yrkanden');
    expect(page.motionDecisions(sverige, decisions).map((d) => d.id)).toEqual(['2023-24-mju5']);
    expect(page.motionHeading(sverige).title).toBe('Följdmotion från Socialdemokraterna');
  });

  it('shows the votes from the motion side and groups yrkande 2-4', () => {
    const groups = page.groupYrkanden(sverige, decisions);
    expect(groups.map((g) => g.yrkanden.map((y) => y.number).join())).toEqual(['1', '2,3,4', '5']);
    expect(groups.map((g) => g.votes[0]?.motion?.totals.slice(0, 3))).toEqual([
      [147, 148, 0],
      [92, 183, 20],
      undefined,
    ]);
    expect(page.pointVoteText(groups[2]!.votes[0]!)).toBe('utan omröstning');
    expect(page.motionTables(groups).map((t) => t.numbers.join())).toEqual(['2,3,4', '1']);
  });
});

describe('answers', () => {
  it('counts each answer when they differ', () => {
    const m = withYrkanden(['Avslag', 'Avslag', 'Bifall', 'Bifall delvis']);
    expect(page.commonAnswer(m, decisions)).toBeNull();
    expect(page.answerSentence(m, decisions)).toBe(
      'Riksdagen avslår två yrkanden och bifaller ett yrkande helt och ett delvis',
    );
  });

  it('has a badge also when the answers differ', () => {
    const m = withYrkanden(['Avslag', 'Bifall']);
    expect(page.answerBadge(m, decisions)).toEqual({ label: 'Bifalls delvis', tone: 'mixed' });
    const open = withYrkanden(['Avslag', null], null);
    expect(page.answerBadge(open, decisions, '2026-09-30')).toEqual({
      label: 'Svar återstår',
      tone: 'neutral',
    });
    expect(page.answerBadge(withYrkanden(['Avslag']), decisions)).toEqual(page.ANSWERS.rejected);
  });

  it('separates not decided from an answer the data lacks', () => {
    expect(page.commonAnswer(withYrkanden([null]), decisions)).toBe('missing');
    const during = '2026-09-30';
    expect(page.commonAnswer(withYrkanden([null], '2099/00:X1'), decisions, during)).toBe(
      'pending',
    );
    expect(page.commonAnswer(withYrkanden([null], null), decisions, during)).toBe('pending');
    const m = withYrkanden(['Avslag', null], null);
    expect(page.answerSentence(m, decisions, during)).toBe(
      'Riksdagen avslår ett yrkande. Ett yrkande är inte avgjort',
    );
  });

  it('counts several undecided yrkanden', () => {
    const m = withYrkanden(['Avslag', null, null], null);
    expect(page.answerSentence(m, decisions, '2026-09-30')).toBe(
      'Riksdagen avslår ett yrkande. Av yrkandena är två inte avgjorda',
    );
  });
});

it('calls no yrkande undecided in a finished term', () => {
  for (const report of [null, '2099/00:X1']) {
    expect(page.commonAnswer(withYrkanden([null], report), decisions, '2026-10-01')).toBe(
      'missing',
    );
  }
});

describe('a point that handles part of a yrkande', () => {
  const motion = (id: string) => motions.find((m) => m.id === id)!;

  it('says so over the table', () => {
    const [table] = page.motionTables(page.groupYrkanden(motion('2022-23-182'), decisions));
    expect(page.tableCaption(table!)).toBe(
      'Yrkande 1 · punkt 3, Infrastruktur för cykling · gäller en del av yrkandet',
    );
  });

  it('says so over every such table', () => {
    for (const m of motions) {
      const groups = page.groupYrkanden(m, decisions);
      const part = groups.some((g) => g.votes.some((v) => v.motion && v.ref.part));
      const said = page
        .motionTables(groups)
        .some((t) => page.tableCaption(t).includes('gäller en del av'));
      expect(said, m.id).toBe(part);
    }
  });
});

it('explains a rejected yrkande beside a vote the committee loses', () => {
  const groups = page.groupYrkanden(
    motions.find((m) => m.id === '2022-23-1233')!,
    decisions,
  );
  const group = groups.find((g) => g.yrkanden.some((y) => y.number === '4'))!;
  expect(page.lostPointNote(group.votes[0]!, group.answer, group.yrkanden.length)).toBe(
    'Riksdagen går emot utskottet och säger ja till en reservation från Socialdemokraterna. Även reservationen säger nej till yrkandena.',
  );
  const [vote] = group.votes;
  expect(page.lostPointNote(vote!, 'rejected', 1)).toMatch(/nej till yrkandet\.$/);
  // Only a winning reservation is said to reject the yrkande.
  const fallen = { ...vote!, point: { ...vote!.point, winner: 'rejected' as const } };
  expect(page.lostPointNote(fallen, 'rejected', 1)).toBe(
    'Riksdagen säger nej till utskottets förslag.',
  );
});

it('has a sentence for a motion without registered yrkanden', () => {
  const m = withYrkanden([]);
  expect(page.commonAnswer(m, decisions, '2026-09-30')).toBe('pending');
  expect(page.answerSentence(m, decisions, '2026-09-30')).toBe(
    'Riksdagen har inte avgjort motionen än',
  );
});

it('says what a vote on the point is about', () => {
  const groups = page.groupYrkanden(
    motions.find((m) => m.id === '2022-23-1233')!,
    decisions,
  );
  const [vote] = groups.find((g) => g.yrkanden.some((y) => y.number === '4'))!.votes;
  expect(page.pointVoteText(vote!)).toBe('Omröstning om utskottets förslag i punkt 4');
  const point = { ...vote!.point, vote: { ...vote!.point.vote!, about: 'reasoning' as const } };
  expect(page.pointVoteText({ point })).toBe('Omröstning om utskottets motivering i punkt 4');
});

it('writes yrkande numbers as runs', () => {
  expect(page.yrkandeLabel(['2', '3', '4', '7'])).toBe('Yrkandena 2–4 och 7');
  expect(page.yrkandeLabel(['1', '2'])).toBe('Yrkandena 1 och 2');
  expect(page.yrkandeLabel(['5'])).toBe('Yrkande 5');
});

it('every committed motion gives a page: an answer, a decision and no false support', () => {
  for (const m of motions) {
    expect(page.answerSentence(m, decisions), m.id).not.toBe('');
    if (m.yrkanden.some((y) => y.chamber !== null)) {
      expect(page.motionDecisions(m, decisions).length, m.id).toBeGreaterThan(0);
    }
    for (const g of page.groupYrkanden(m, decisions)) {
      // A vote for the yrkande never ends in a no, or the other way round.
      const [vote, ...more] = g.votes;
      if (vote?.motion && more.length === 0 && !vote.ref.part) {
        const [yes, no] = vote.motion.totals;
        expect(yes > no, `${m.id} punkt ${vote.ref.punkt}`).toBe(g.answer !== 'rejected');
      }
    }
  }
});

it('indexes mot evidence by the motion', () => {
  const promise = {
    id: 'p',
    title: 'P',
    parties: ['S' as const],
    roles: {},
    verdict: { value: 'unassessed' as const },
    evidence: [
      { kind: 'mot', dok_id: 'HB022761', relevance: 'partial', note: 'n' },
      { kind: 'bet', dok_id: 'HB01MJU5', relevance: 'partial' },
    ],
  } as unknown as Parameters<typeof page.buildMotionPromiseIndex>[0][number];
  const index = page.buildMotionPromiseIndex([promise]);
  expect([...index.keys()]).toEqual(['HB022761']);
  expect(index.get('HB022761')![0]).toMatchObject({ relevance: 'partial', note: 'n' });
});
