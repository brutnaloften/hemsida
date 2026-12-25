/**
 * Small `dokumentstatus`-shaped fixtures for `sources.test.ts` (one per document kind it needs to
 * tell apart). Shape mirrors `tools/lib/riksdag.fixtures.ts`'s recorded responses, trimmed further.
 */

export const dokumentstatusDir = {
  dokumentstatus: {
    dokument: {
      dok_id: 'HBB11',
      doktyp: 'dir',
      rm: '2023',
      beteckning: '1',
      datum: '2023-01-12',
      titel: 'Tilläggsdirektiv till Biometriutredningen',
      organ: 'Ju-dep',
      status: 'Klar',
      dokument_url_html: 'https://data.riksdagen.se/dokument/HBB11.html',
    },
  },
};

export const dokumentstatusSfs = {
  dokumentstatus: {
    dokument: {
      dok_id: 'SFS20247',
      doktyp: 'sfs',
      rm: '2024',
      beteckning: '2024:7',
      datum: '2024-01-25',
      titel: 'Lag (2024:7) om preventiva vistelseförbud',
      organ: 'Justitiedepartementet L4',
      status: 'Klar',
      dokument_url_html: 'https://data.riksdagen.se/dokument/SFS20247.html',
    },
  },
};

export const dokumentstatusMot = {
  dokumentstatus: {
    dokument: {
      dok_id: 'HB02Sk123',
      doktyp: 'mot',
      rm: '2023/24',
      beteckning: '123',
      datum: '2023-10-03',
      titel: 'En motion om skatt',
      organ: '',
      status: 'Klar',
      dokument_url_html: 'https://data.riksdagen.se/dokument/HB02Sk123.html',
    },
  },
};

export const dokumentstatusSkr = {
  dokumentstatus: {
    dokument: {
      dok_id: 'HB03Skr9',
      doktyp: 'skr',
      rm: '2023/24',
      beteckning: '9',
      datum: '2023-09-15',
      titel: 'En skrivelse',
      organ: '',
      status: 'Klar',
      dokument_url_html: 'https://data.riksdagen.se/dokument/HB03Skr9.html',
    },
  },
};

/** A regeringens skrivelse, as the Riksdag store actually files it: doktyp `prop`, distinguishable
 * from a real proposition only by its text starting with "Regeringens skrivelse" (`isSkrivelse` in
 * `../../apply-links.ts`). Paired with `dokumentstatusSkrAsPropText` in sources.test.ts. */
export const dokumentstatusSkrAsProp = {
  dokumentstatus: {
    dokument: {
      dok_id: 'HB04Skr5',
      doktyp: 'prop',
      rm: '2023/24',
      beteckning: '5',
      datum: '2023-10-20',
      titel: 'Regeringens skrivelse om en nationell strategi',
      organ: '',
      status: 'Klar',
      dokument_url_html: 'https://data.riksdagen.se/dokument/HB04Skr5.html',
    },
  },
};

export const dokumentstatusSkrAsPropText =
  '<dokumentstatus><dokument><doktyp>prop</doktyp>' +
  '<text>Regeringens skrivelse 2023/24:5 om en nationell strategi.</text></dokument></dokumentstatus>';

/** A `prop` with no `dokument_url_html`: paired with an empty-text fixture to exercise the
 * "document has no text" rejection. */
export const dokumentstatusPropNoText = {
  dokumentstatus: {
    dokument: {
      dok_id: 'HB0999',
      doktyp: 'prop',
      rm: '2023/24',
      beteckning: '99',
      datum: '2023-11-01',
      titel: 'En proposition utan text',
      organ: '',
      status: 'Klar',
      dokument_url_html: 'https://data.riksdagen.se/dokument/HB0999.html',
    },
  },
};
