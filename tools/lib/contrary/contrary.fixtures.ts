/**
 * Fixtures for the contrary-decision check (hemsida-fu6g), modelled on the case that motivated it:
 * C's promise to tear up the opening to restrict the abortion right for foreign citizens, and C's
 * sibling promise to protect the abortion right in the constitution, which got Bet. 2026/27:KU9 and
 * SFS 2026:1894 (the amendment that kept that opening). Texts are condensed; designations and dates
 * are the real ones.
 */
import type { PromiseRecord } from '../schema.ts';
import { promiseSchema } from '../schema.ts';

const promise = (over: Record<string, unknown>): PromiseRecord =>
  promiseSchema.parse({
    term: '2026-2030',
    description: 'Beskrivning.',
    source: { id: 'valmanifest-2026-c', page: 76 },
    parties: ['C'],
    roles: { C: 'government' },
    type: 'legislative',
    area: 'Hälso- och sjukvård',
    verdict: { value: 'unassessed', reasoning: '', date: '2026-11-25', history: [] },
    evidence: [],
    ...over,
  });

export const SOU3 = {
  kind: 'bet',
  dok_id: 'HE01SoU3',
  designation: 'Bet. 2026/27:SoU3',
  title: 'En förändrad abortlag',
  date: '2026-11-18',
  url: 'https://data.riksdagen.se/dokument/HE01SoU3.html',
  relevance: 'partial',
  note: null,
} as const;
export const KU9 = {
  kind: 'bet',
  dok_id: 'HE01KU9',
  designation: 'Bet. 2026/27:KU9',
  title: 'En grundlagsskyddad aborträtt (vilande grundlagsförslag)',
  date: '2026-11-05',
  url: 'https://data.riksdagen.se/dokument/HE01KU9.html',
  relevance: 'partial',
  note: null,
} as const;
export const SFS1894 = {
  kind: 'sfs',
  dok_id: 'sfs-2026-1894',
  designation: 'SFS 2026:1894',
  title: 'Lag (2026:1894) om ändring i regeringsformen',
  date: '2027-01-01',
  url: 'https://svenskforfattningssamling.se/doc/20261894.html',
  relevance: 'partial',
  note: null,
} as const;

export const PROTECT = promise({
  id: 'val2026-c-grundlagsskydda-abortratten-i-sverige-och-i-hela-eu',
  title: 'Grundlagsskydda aborträtten i Sverige och i hela EU',
  area: 'Rättsstat och demokrati',
  keywords: ['abort', 'grundlag', 'aborträtt', 'EU'],
  verdict: {
    value: 'partially_fulfilled',
    assessedBy: 'ai',
    reasoning: 'Riksdagen förde in rätten till abort i regeringsformen genom SFS 2026:1894.',
    date: '2026-12-26',
    history: [],
  },
  evidence: [KU9, SOU3, SFS1894],
});

export const TEAR_UP = promise({
  id: 'val2026-c-riv-upp-tidoregeringens-oppning-att-kunna-begransa',
  title: 'Riv upp Tidöregeringens öppning att kunna begränsa aborträtten för utländska medborgare',
  keywords: ['abort', 'utländska medborgare', 'aborträtt', 'Tidöregeringen'],
  evidence: [SOU3],
});

/** Another C promise on the constitution: one shared keyword only, so not on the same topic. */
export const OTHER_CONSTITUTIONAL = promise({
  id: 'val2026-c-grundlagsskydda-public-service',
  title: 'Grundlagsskydda public service',
  keywords: ['grundlag', 'public service'],
});

/** M's promise on the same topic: another party, never a target of C's decisions. */
export const M_ABORTION = promise({
  id: 'val2026-m-rosta-igenom-grundlagsskydd-for-ratten-till-abort',
  title: 'Rösta igenom grundlagsskydd för rätten till abort',
  source: { id: 'valmanifest-2026-m' },
  parties: ['M'],
  roles: { M: 'government' },
  keywords: ['abort', 'aborträtt'],
});

/** Condensed Bet. 2026/27:KU9 in the `.text` shape (dokumentstatus with escaped HTML). */
export const KU9_TEXT = `<dokumentstatus><dokument>
 <dok_id>HE01KU9</dok_id>
 <html>&lt;h2&gt;&lt;span&gt;Utskottets förslag till riksdagsbeslut&lt;/span&gt;&lt;/h2&gt;
&lt;p&gt;&lt;span&gt;Riksdagen antar det vilande förslaget till lag om ändring i regeringsformen.&lt;/span&gt;&lt;/p&gt;
&lt;h2&gt;&lt;span&gt;Utskottets överväganden&lt;/span&gt;&lt;/h2&gt;
&lt;p&gt;&lt;span&gt;Förslaget innebär att rätten till abort förs in i regeringsformen och att särskilda begränsningar av aborträtten får göras genom lag för andra än svenska medborgare.&lt;/span&gt;&lt;/p&gt;
&lt;p class="Avsnittsrubrik"&gt;&lt;span&gt;Särskilda yttranden&lt;/span&gt;&lt;/p&gt;
&lt;p class="Srskiltyttranderubrik"&gt;&lt;span&gt;Vilande förslag (C)&lt;/span&gt;&lt;/p&gt;
&lt;p&gt;&lt;span&gt;Centerpartiet har invändningar mot skyddet av aborträtten, men det vilande förslaget kan endast antas eller förkastas i sin helhet.&lt;/span&gt;&lt;/p&gt;
&lt;p class="Bilagerubrik"&gt;&lt;span&gt;Bilaga 1&lt;/span&gt;&lt;/p&gt;
</html>
</dokument></dokumentstatus>`;

export const SFS1894_TEXT =
  'Svensk författningssamling Lag om ändring i regeringsformen Utfärdad den 19 november 2026. ' +
  '2 kap. 13 § Var och en har rätt att avbryta en graviditet. 25 § För andra än svenska medborgare ' +
  'här i riket får särskilda begränsningar göras genom lag i fråga om följande fri- och ' +
  'rättigheter: 7. rätten att avbryta en graviditet (13 §).';

/** Committee points of KU9 with the recorded party votes. */
export const KU9_POINTS = [
  {
    punkt: '1',
    rubrik: 'Vilande förslag',
    forslag: 'Riksdagen antar det vilande förslaget till lag om ändring i regeringsformen.',
    votering_id: 'a4ffc05d-04b4-4139-a9eb-a0ed698b0443',
    votes: { S: 'yes', SD: 'yes', C: 'yes', M: 'yes', KD: 'yes', L: 'yes', MP: 'no', V: 'no' },
    kind: 'decision',
  },
] as const;
