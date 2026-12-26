import { describe, expect, it } from 'vitest';
import { COMMITTEES, slugify } from './common.ts';
import { COMMITTEE_NAMES } from './schema.ts';

describe('slugify', () => {
  it('truncates at the last word boundary instead of mid-word', () => {
    // The model-proposed slug text (`raw.slug`, not the promise's title) behind
    // PR #306: before this fix, its slug was cut at the hard 60-char boundary mid-word, producing the
    // stub "val2026-m-sank-aldersgransen-pa-systembolaget-till-18-ar-for-ol-och-vi"
    // (losing the trailing "n" of "vin") before being hand-renamed in commit
    // 72e61edc.
    const input = 'Sänk åldersgränsen på Systembolaget till 18 år för öl och vin';
    const slug = slugify(input);

    expect(slug.length).toBeLessThanOrEqual(60);
    // The final word ("vin") doesn't fit within the limit at all, so it is
    // dropped whole rather than truncated into the partial word "vi".
    expect(slug).toBe('sank-aldersgransen-pa-systembolaget-till-18-ar-for-ol-och');
    expect(slug.endsWith('-vi')).toBe(false);
    expect(slug.endsWith('vin')).toBe(false);
  });

  it('keeps a word that ends exactly at the 60-char limit, even when more words follow', () => {
    // Same sentence with one more short word ("vi nu" instead of "vin"): now
    // the word "vi" ends exactly at index 60. A boundary search that first
    // slices to 60 characters and then looks for a hyphen inside that slice
    // never sees a hyphen AT index 60 and wrongly backs off to the previous
    // one, dropping "vi" even though it fits exactly. Searching the full
    // string with `lastIndexOf('-', 60)` finds it correctly.
    const input = 'Sänk åldersgränsen på Systembolaget till 18 år för öl och vi nu';
    const slug = slugify(input);

    expect(slug).toBe('sank-aldersgransen-pa-systembolaget-till-18-ar-for-ol-och-vi');
    expect(slug.length).toBe(60);
  });

  it('drops a trailing word that starts right at the 60-char limit', () => {
    // The word "d" starts past the limit (its leading hyphen sits exactly at
    // index 60); it must be dropped whole, and the long run of "c"s before
    // it must be kept in full rather than being chopped down to just "ab".
    const input = 'ab ' + 'c'.repeat(57) + ' d';
    const slug = slugify(input);

    expect(slug).toBe('ab-' + 'c'.repeat(57));
    expect(slug.length).toBe(60);
  });

  it('leaves a slug at or just under the 60-char limit unchanged', () => {
    const exactly60 = 'a'.repeat(60);
    expect(slugify(exactly60)).toBe(exactly60);
    expect(slugify(exactly60).length).toBe(60);

    const justUnder60 = 'a'.repeat(59);
    expect(slugify(justUnder60)).toBe(justUnder60);
  });

  it('hard cuts at 60 characters when there is no hyphen to back off to', () => {
    expect(slugify('b'.repeat(70))).toBe('b'.repeat(60));
  });

  it('backs off to an early hyphen even when that drops almost the whole slug', () => {
    // Known degenerate case: a short first word followed by one very long
    // word with no further hyphens anywhere near the limit. Backing off to
    // the only available hyphen collapses the slug down to just that first
    // word, losing almost all of the 60-char budget. Accepted for now rather
    // than adding a minimum-length heuristic, since this input shape (one
    // giant unbroken token) doesn't occur in real promise titles.
    const input = 'x ' + 'b'.repeat(70);
    expect(slugify(input)).toBe('x');
  });
});

describe('COMMITTEES', () => {
  it('lists the same codes as the schema committee names used by the no_evidence check', () => {
    expect([...COMMITTEES].sort()).toEqual(Object.keys(COMMITTEE_NAMES).sort());
  });
});
