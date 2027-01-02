import { describe, expect, it } from 'vitest';
import { isClearUrl } from '../slugs.ts';
import { netpublicator } from './netpublicator.ts';

const API = 'https://docs.netpublicator.com/api/public/r00000000/read';
const FOLDER = 'aaaaaaaaaaaa-bbbbbbbbbbbb';
const LIST = `${API}?hash=${FOLDER}&isr=false`;
const DOCUMENT = '0123456789abcdef0123-4567-89ab-cdef-0123456789ab';

const answer = (...items: object[]) => JSON.stringify({ history: [], items });
const item = (type: string, id: string, text: string, time: string | null = null) => ({
  type,
  id,
  text,
  description: null,
  meeting_time: time,
});

describe('netpublicator', () => {
  const list = answer(
    item('meeting', 'cccccccccccc', '2026-11-26', '09:00'),
    item('channel', 'dddddddddddd', '2026-12-09 Stora salen'),
    item('channel', 'eeeeeeeeeeee', '2026'),
    item('channel', 'ffffffffffff', '2021'),
    item('channel', '111111111111', 'Arkiv protokoll 2020-2025'),
    item('document', DOCUMENT, 'Arbetsordning 2026-11-26'),
  );

  it('lists meetings, also those kept as folders named by date', () => {
    expect(netpublicator.listMeetings(list, LIST)).toEqual([
      {
        url: `https://www.netpublicator.com/reader/r00000000#--chn-${FOLDER}-cccccccccccc`,
        source: `${API}?hash=${FOLDER}-cccccccccccc&isr=false`,
        date: '2026-11-26',
        time: '09:00',
      },
      {
        url: `https://www.netpublicator.com/reader/r00000000#--chn-${FOLDER}-dddddddddddd`,
        source: `${API}?hash=${FOLDER}-dddddddddddd&isr=false`,
        date: '2026-12-09',
      },
    ]);
  });

  it('follows the folders of the term’s years and no archive', () => {
    expect(netpublicator.moreLists!(list, LIST, '2026-2030')).toEqual([
      `${API}?hash=${FOLDER}-eeeeeeeeeeee&isr=false`,
    ]);
  });

  it('gives nothing for a response that is not the reader’s', () => {
    expect(netpublicator.listMeetings('<html></html>', LIST)).toEqual([]);
    expect(netpublicator.listMeetings('null', LIST)).toEqual([]);
  });

  it('takes the council’s minutes only', () => {
    const page = answer(
      item('document', DOCUMENT, 'Regionfullm&#228;ktiges protokoll 2026-11-26, signerat'),
      item('document', 'a1', 'Regionfullm&#228;ktiges kallelse 2026-11-26'),
      item('document', 'a2', 'Protokoll regionfullm&#228;ktiges valberedning 2026-11-16'),
      item('document', 'a3', 'Protokollsutdrag RF &#167; 12'),
      item('document', 'a4', 'Omr&#246;stningsbilaga 1 &#167; 234'),
      item('document', 'a5', 'Anslag protokoll regionfullm&#228;ktige'),
    );
    const source = `${API}?hash=${FOLDER}-cccccccccccc&isr=false`;
    expect(netpublicator.minutes(page, source)).toEqual([
      {
        url: `https://docs.netpublicator.com/api/public/r00000000/document/${DOCUMENT}?hash=${FOLDER}-cccccccccccc`,
        id: DOCUMENT,
        label: 'Regionfullmäktiges protokoll 2026-11-26, signerat',
      },
    ]);
  });

  it('takes minutes named after the council’s initials', () => {
    const page = answer(
      item('document', DOCUMENT, 'RF protokoll 2026-02-24 justerat'),
      item('document', 'a1', 'Protokoll RF 2026-04-22'),
      item('document', 'a2', 'Kallelse RF 2026-02-24'),
    );
    const source = `${API}?hash=${FOLDER}-cccccccccccc&isr=false`;
    expect(netpublicator.minutes(page, source).map((d) => d.label)).toEqual([
      'RF protokoll 2026-02-24 justerat',
      'Protokoll RF 2026-04-22',
    ]);
  });

  it('keys a meeting on its own id, whichever folder holds it', () => {
    const at = (path: string) => `https://www.netpublicator.com/reader/r00000000#--chn-${path}`;
    expect(netpublicator.meetingKey!(at('aaaaaaaaaaaa-cccccccccccc'))).toBe(
      netpublicator.meetingKey!(at('aaaaaaaaaaaa-999999999999-cccccccccccc')),
    );
  });

  it('stores only URLs made of ids', () => {
    const source = `${API}?hash=${FOLDER}-cccccccccccc&isr=false`;
    const [meeting] = netpublicator.listMeetings(list, LIST);
    const [document] = netpublicator.minutes(
      answer(item('document', DOCUMENT, 'Protokoll regionfullmäktige')),
      source,
    );
    expect(isClearUrl(meeting!.url)).toBe(true);
    expect(isClearUrl(document!.url)).toBe(true);
    expect(isClearUrl(`${document!.url}&name=anna-andersson`)).toBe(false);
    expect(isClearUrl('https://www.netpublicator.com/reader/r00000000#anna-andersson')).toBe(false);
    expect(isClearUrl('https://docs.netpublicator.com/api/public/anna/document/x')).toBe(false);
  });
});
