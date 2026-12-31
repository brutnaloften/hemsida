/** Trimmed excerpts of 2023/24:MJU5 (HB01MJU5) and of the annex of 2023/24:CU14 (HB01CU14). */

const escape = (html: string) =>
  html.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const paragraphs = (lines: string[]) => lines.map((l) => `<p><span>${l}</span></p>`).join('\n');

export const point = (punkt: number, rubrik: string, lines: string[], against = 0) => `
<utskottsforslag>
  <punkt>${punkt}</punkt>
  <rubrik>${rubrik}</rubrik>
  <forslag>${escape(lines.join('<BR/>\n'))}</forslag>
  <motforslag_nummer>${against}</motforslag_nummer>
  <votering_sammanfattning_html>${
    against
      ? escape(
          `<table><caption>Utskottets förslag mot reservation ${against} (S)</caption></table>`,
        )
      : ''
  }</votering_sammanfattning_html>
</utskottsforslag>`;

/** Number null: a sole reservation, printed under `Reservation` without one. */
export const reservation = (number: number | null, heading: string, lines: string[]) =>
  paragraphs([
    number === null ? 'Reservation' : `${number}.`,
    heading,
    'av Anna-Caren Sätherberg (S).',
    'Förslag till riksdagsbeslut',
    ...lines,
    'Ställningstagande',
    'Vi anser att ...',
  ]);

export const annex = (heading: string, rows: [string, string, string][]) =>
  `<table>${[['Motion', 'Motionärer', 'Yrkanden'], [heading], ...rows]
    .map((cells) => `<tr>${cells.map((c) => `<td><p><span>${c}</span></p></td>`).join('')}</tr>`)
    .join('')}</table>`;

export const report = (points: string[], html: string[] = []) =>
  `<dokumentstatus><dokument><html>${escape(html.join('\n'))}</html></dokument>` +
  `<dokutskottsforslag>${points.join('')}</dokutskottsforslag></dokumentstatus>`;

export const MJU5 = report(
  [
    point(
      1,
      'Reduktionsnivåer för bensin och diesel',
      [
        'Riksdagen antar regeringens förslag till lag om ändring i lagen (2017:1201).',
        'Därmed bifaller riksdagen proposition 2023/24:28 och avslår motionerna',
        '2023/24:2758 av Kajsa Fredholm m.fl. (V) yrkande 1,',
        '2023/24:2760 av Elin Söderberg m.fl. (MP),',
        '2023/24:2761 av Anna-Caren Sätherberg (S) yrkande 1 och',
        '2023/24:2763 av Rickard Nordin m.fl. (C) yrkande 1.',
      ],
      1,
    ),
    point(
      2,
      'Nya modeller för reduktionsplikten',
      [
        'Riksdagen avslår motionerna',
        '2023/24:2761 av Anna-Caren Sätherberg (S) yrkandena 2-4 och',
        '2023/24:2763 av Rickard Nordin m.fl. (C) yrkandena 2 och 5.',
      ],
      2,
    ),
    point(4, 'Bränslekvalitetskrav', [
      'Riksdagen avslår motionerna',
      '2023/24:2761 av Anna-Caren Sätherberg (S) yrkande 5 och',
      '2023/24:2763 av Rickard Nordin m.fl. (C) yrkande 4.',
    ]),
  ],
  [
    reservation(1, 'Reduktionsnivåer för bensin och diesel, punkt 1 (S, V, C, MP)', [
      'Riksdagen avslår regeringens förslag.',
      'Därmed bifaller riksdagen motionerna',
      '2023/24:2758 av Kajsa Fredholm m.fl. (V) yrkande 1,',
      '2023/24:2760 av Elin Söderberg m.fl. (MP),',
      '2023/24:2761 av Anna-Caren Sätherberg (S) yrkande 1 och',
      '2023/24:2763 av Rickard Nordin m.fl. (C) yrkande 1 och',
      'avslår proposition 2023/24:28.',
    ]),
    reservation(2, 'Nya modeller för reduktionsplikten, punkt 2 (S)', [
      'Riksdagen ställer sig bakom det som anförs i reservationen.',
      'Därmed bifaller riksdagen motion',
      '2023/24:2761 av Anna-Caren Sätherberg (S) yrkandena 2–4 och',
      'avslår motion',
      '2023/24:2763 av Rickard Nordin m.fl. (C) yrkandena 2 och 5.',
    ]),
  ],
);

export const ANNEX = report(
  [
    point(4, 'Motioner som bereds förenklat', [
      'Riksdagen avslår de motionsyrkanden som finns upptagna under denna punkt i utskottets förteckning över avstyrkta motionsyrkanden.',
    ]),
  ],
  [
    annex('4. Motioner som bereds förenklat', [
      ['2023/24:404', 'Mikael Eskilandersson m.fl. (SD)', '2–13'],
      ['2023/24:743', 'Boriana Åberg (M)', ''],
      ['2023/24:1628', 'Niels Paarup-Petersen (C)', '8 och 6.1'],
      ['2023/24:2664', 'Janine Alm Ericson m.fl. (MP)', 'se ovan'],
    ]),
  ],
);
