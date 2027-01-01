import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { meetingplus } from './meetingplus.ts';

const page = (name: string) =>
  readFileSync(new URL(`fixtures/${name}.html`, import.meta.url), 'utf8');

const PILOTS = [
  {
    name: 'stockholm',
    council: 'https://meetingspublic.stockholm.se/committees/kommunfullmaktige',
    dates: ['2027-02-01', '2026-12-16', '2026-11-16', '2026-09-21'],
    meeting: 'mote-2026-11-16',
    // The verbatim record of the debate is left out.
    minutes: ['signerad-protokoll-kf-2026-11-16pdf'],
  },
  {
    name: 'malmo',
    council: 'https://motenmedborgarportal.malmo.se/committees/kommunfullmaktige',
    dates: ['2027-02-04', '2026-11-25', '2026-10-29'],
    meeting: 'mote-2026-11-25',
    minutes: ['protokoll-kf-2026-11-25pdf'],
  },
  {
    name: 'vastmanland',
    council: 'https://meetingsplus.regionvastmanland.se/committees/regionfullmaktige',
    dates: ['2027-02-16', '2026-11-10', '2026-10-15'],
    meeting: 'mote-2026-11-10',
    minutes: ['protokoll-regionfullmaktige-2026-11-10pdf'],
  },
];

describe.each(PILOTS)('MeetingPlus pages of $name', (pilot) => {
  it('lists the meetings and not the other links', () => {
    const meetings = meetingplus.listMeetings(page(`${pilot.name}-list`), pilot.council);
    expect(meetings.map((m) => m.date)).toEqual(pilot.dates);
    expect(meetings[0]!.url).toBe(`${pilot.council}/mote-${pilot.dates[0]}`);
    expect(meetings[0]!.time).toMatch(/^\d{2}:\d{2}$/);
  });

  it('takes the minutes and not the attachments', () => {
    const url = `${pilot.council}/${pilot.meeting}`;
    const documents = meetingplus.minutes(page(`${pilot.name}-meeting`), url);
    expect(documents.map((d) => d.id)).toEqual(pilot.minutes);
    expect(documents[0]!.url).toBe(`${url}/protocol/${pilot.minutes[0]}?downloadMode=open`);
  });
});

describe('MeetingPlus traps', () => {
  const council = 'https://meetings.example.se/committees/kf';
  const tab = (inside: string) =>
    `<div id="protocolTabContent">${inside}<a id="downloadAllFromProtocol" href="/api/x">Allt</a></div>`;

  it('keeps every part of split minutes, relative links resolved', () => {
    const html = tab(
      '<a href="/welcome-sv/n/kf/mote-1/protocol/protokoll-omedelbar-s5pdf?downloadMode=open">§ 5</a>' +
        '<a href="/welcome-sv/n/kf/mote-1/protocol/protokollpdf?downloadMode=open">Protokoll</a>',
    );
    expect(meetingplus.minutes(html, `${council}/mote-1`).map((d) => d.url)).toEqual([
      'https://meetings.example.se/welcome-sv/n/kf/mote-1/protocol/protokoll-omedelbar-s5pdf?downloadMode=open',
      'https://meetings.example.se/welcome-sv/n/kf/mote-1/protocol/protokollpdf?downloadMode=open',
    ]);
  });

  it('takes a transcript or an appendix on its own as no minutes yet', () => {
    const html = tab(
      '<a href="/a/protocol/protokoll-med-debattpdf">Protokoll med debatt.pdf</a>' +
        '<a href="/a/protocol/bilaga-1pdf">Bilaga 1.pdf</a>',
    );
    expect(meetingplus.minutes(html, `${council}/mote-1`)).toEqual([]);
  });

  it('finds no minutes without the tab, its links or an end to its buttons', () => {
    const url = `${council}/mote-1`;
    expect(meetingplus.minutes('<h1>404</h1>', url)).toEqual([]);
    expect(meetingplus.minutes(tab(''), url)).toEqual([]);
    expect(
      meetingplus.minutes('<div id="protocolTabContent"><a href="/a/protocol/x">x</a>', url),
    ).toEqual([]);
  });

  it('takes a meeting with an irregular slug by the date in its text', () => {
    const html = `<a href="/committees/kf/extra-mote">2026-11-02 18:00</a>
      <a href="/committees/annan/mote-2026-11-03">2026-11-03</a>`;
    expect(meetingplus.listMeetings(html, council)).toEqual([
      { url: `${council}/extra-mote`, date: '2026-11-02', time: '18:00' },
    ]);
  });
});
