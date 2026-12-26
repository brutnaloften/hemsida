import { describe, expect, it } from 'vitest';
import { directiveNumber, souCitesDirective, souVerifiedFromDir } from './sou-directive.ts';

/** A PDF-converted SOU: a ToC page, then the summary, the assignment chapter and references. */
const sou = (assignment: string, references = '') => `<html>
<DIV id="page_1"><TABLE>
<TR><TD><A href="#page_2">Sammanfattning</A></TD><TD><A href="#page_2">2</A></TD></TR>
<TR><TD><A href="#page_3">1 Utredningens uppdrag</A></TD><TD><A href="#page_3">3</A></TD></TR>
<TR><TD><A href="#page_4">2 Bakgrund</A></TD><TD><A href="#page_4">4</A></TD></TR>
<TR><TD><A href="#page_5">Referenser</A></TD><TD><A href="#page_5">5</A></TD></TR>
</TABLE></DIV>
<DIV id="page_2"><P>Sammanfattning</P><P>Utredningen föreslår en ny ordning för något viktigt.</P></DIV>
<DIV id="page_3"><P>1 Utredningens uppdrag</P><P>${assignment}</P></DIV>
<DIV id="page_4"><P>2 Bakgrund</P><P>Frågan har utretts tidigare av en annan utredning (dir. 2019:12).</P></DIV>
<DIV id="page_5"><P>Referenser</P><P>${references}</P></DIV>
</html>`;

describe('directiveNumber', () => {
  it('reads a dir designation', () => {
    expect(directiveNumber('Dir. 2020:30')).toEqual({ year: '2020', n: '30' });
    expect(directiveNumber('SOU 2020:30')).toBeNull();
  });
});

describe('souCitesDirective', () => {
  const own = sou(
    'Av direktiven (Dir. 2020:70) som ligger till grund för uppdraget framgår följande.',
  );
  it('finds the directive in the assignment chapter', () => {
    expect(souCitesDirective(own, 'Dir. 2020:70')).toBe(true);
    expect(souCitesDirective(own, 'Dir. 2020:7')).toBe(false);
  });
  it('ignores another inquiry’s directive outside the SOU’s own sections and in references', () => {
    expect(souCitesDirective(own, 'Dir. 2019:12')).toBe(false);
    const refs = sou('Uppdraget beskrivs här.', 'Dir. 2021:5. En annan utredning.');
    expect(souCitesDirective(refs, 'Dir. 2021:5')).toBe(false);
  });
});

describe('souVerifiedFromDir', () => {
  const texts: Record<string, string> = {
    S1: sou('Regeringen beslutade att tillkalla en särskild utredare (dir. 2020:70).'),
    S2: sou('Uppdraget beskrivs utan hänvisning.'),
  };
  const read = (id: string) => texts[id];
  const dir = { kind: 'dir', dok_id: 'D1', designation: 'Dir. 2020:70' };
  it('needs every SOU to name a linked directive', () => {
    expect(souVerifiedFromDir([dir, { kind: 'sou', dok_id: 'S1' }], read)).toBe(true);
    expect(
      souVerifiedFromDir([dir, { kind: 'sou', dok_id: 'S1' }, { kind: 'sou', dok_id: 'S2' }], read),
    ).toBe(false);
  });
  it('is false without a dir, without an SOU, or without the SOU text', () => {
    expect(souVerifiedFromDir([{ kind: 'sou', dok_id: 'S1' }], read)).toBe(false);
    expect(souVerifiedFromDir([dir], read)).toBe(false);
    expect(souVerifiedFromDir([dir, { kind: 'sou', dok_id: 'S9' }], read)).toBe(false);
  });
});
