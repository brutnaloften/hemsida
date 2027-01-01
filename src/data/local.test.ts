/** The committed local files against their schemas, paths and place records. */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  localMeetingSchema,
  localMotionsSchema,
  meetingFileName,
  unmatchedAnswers,
  unknownMeetingParties,
  unknownMotionParties,
  type LocalMeeting,
  type LocalMotions,
} from '../schema/local-meeting.ts';
import { placeFileName, placeSchema, placeSetIssues, type Place } from '../schema/place.ts';

const DATA = fileURLToPath(new URL('.', import.meta.url));

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const readJson = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));

const problems: string[] = [];
const places = new Map<string, Place>();
for (const file of files(join(DATA, 'places'))) {
  const name = relative(DATA, file);
  const parsed = placeSchema.safeParse(readJson(file));
  if (!parsed.success) problems.push(`${name}: ${parsed.error.message}`);
  else if (name !== join('places', `${placeFileName(parsed.data)}.json`)) {
    problems.push(`${name}: file name does not match level and slug`);
  } else places.set(placeFileName(parsed.data), parsed.data);
}

const localFiles = readdirSync(DATA)
  .filter((d) => /^\d{4}-\d{4}$/.test(d))
  .flatMap((term) => files(join(DATA, term, 'local')));

const meetings: LocalMeeting[] = [];
const lists: LocalMotions[] = [];

for (const file of localFiles) {
  const name = relative(DATA, file).split(sep).join('/');
  const isList = name.endsWith('/motions.json');
  const parsed = (isList ? localMotionsSchema : localMeetingSchema).safeParse(readJson(file));
  if (!parsed.success) {
    problems.push(`${name}: ${parsed.error.message}`);
    continue;
  }
  const record = parsed.data;
  if ('motions' in record) lists.push(record);
  else meetings.push(record);
  const dir = `${record.term}/local/${record.level}/${record.place}`;
  const expected =
    'motions' in record ? `${dir}/motions.json` : `${dir}/meetings/${meetingFileName(record)}.json`;
  if (name !== expected) problems.push(`${name}: expected ${expected}`);
  const place = places.get(placeFileName({ level: record.level, slug: record.place }));
  if (!place) {
    problems.push(`${name}: no place record`);
    continue;
  }
  const unknown =
    'motions' in record
      ? unknownMotionParties(record, place)
      : unknownMeetingParties(record, place);
  if (unknown.length > 0) problems.push(`${name}: unknown parties ${unknown.join(', ')}`);
}

for (const list of lists) {
  const unmatched = unmatchedAnswers(list, meetings);
  if (unmatched.length > 0) {
    problems.push(
      `${list.term}/${list.level}/${list.place}: answers without an item: ${unmatched.join(', ')}`,
    );
  }
}

describe('local data files', () => {
  it('are valid, filed under their place and use its parties', () => {
    expect(problems).toEqual([]);
  });

  it('have unique slugs and codes and known regions', () => {
    expect(placeSetIssues([...places.values()])).toEqual([]);
  });
});
