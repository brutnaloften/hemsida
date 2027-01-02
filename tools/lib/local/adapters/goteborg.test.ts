import { describe, expect, it } from 'vitest';
import { goteborg } from './goteborg.ts';

const LIST = 'https://www4.goteborg.se/prod/x/SamrumPortal.nsf/aa?OpenView';

const category = (value: string) =>
  `<tr><td><a href="#"><img alt="Show details for ${value}"></a></td></tr>`;
const row = (id: string, title: string) =>
  `<tr><td><a href="/prod/x/SamrumPortal.nsf/aa/${id}!OpenDocument">${title}</a></td></tr>`;

describe('the Göteborg list', () => {
  it('takes the minutes by date, with the paragraphs adjusted at once as a further page', () => {
    const list = [
      category('2026-11-26'),
      category('Protokoll'),
      row('b1', 'Protokoll omedelbar justering'),
      row('b2', 'KF protokoll'),
      category('Snabbprotokoll'),
      row('b3', 'Snabbprotokoll'),
      category('2026-12-10'),
      category('Protokoll'),
      row('c1', 'Protokoll omedelbar justering'),
      category('Motion'),
      row('c2', 'Motion av Testa Testsson (S)'),
    ].join('\n');
    const base = 'https://www4.goteborg.se/prod/x/SamrumPortal.nsf/aa';
    expect(goteborg.listMeetings(list, LIST)).toEqual([
      {
        url: `${base}/b2!OpenDocument`,
        date: '2026-11-26',
        also: [`${base}/b1!OpenDocument`],
      },
    ]);
  });

  it('takes the PDFs of the minutes once, and no quick or statement minutes', () => {
    const file = (name: string) =>
      `<a href="/prod/x/SamrumPortal.nsf/0A/$File/${name}?OpenElement">x</a>`;
    const page = `${file('KF_protokoll_20261126.pdf')}${file('Snabbprotokoll_20261126.pdf')}${file(
      'Yttrandeprotokoll.pdf',
    )}${file('Tjansteutlatande.pdf')}<noscript>${file('protokoll_kopia.pdf')}</noscript>`;
    expect(goteborg.minutes(page, LIST).map((d) => d.id)).toEqual(['KF_protokoll_20261126.pdf']);
  });
});
