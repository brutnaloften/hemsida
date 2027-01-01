/** The list row of a motion, pure so it can be tested without Astro. */
import type { MotionResult, MotionRowData } from '@/lib/motion-filter';
import { MOTION_RESULT_LABELS } from '@/lib/motion-filter';
import {
  ANSWERS,
  answerOf,
  commonAnswer,
  motionDecisions,
  motionHeading,
  motionParties,
  type Answer,
  type DecisionsByReport,
} from '@/lib/motion-page';
import { countWord } from '@/lib/decision-text';
import type { Motion } from '@/schema/motion';

const ORDER: Answer[] = ['rejected', 'adopted', 'partly', 'pending', 'missing'];

function resultOf(answers: readonly Answer[]): MotionResult {
  const all = (a: Answer) => answers.every((x) => x === a);
  if (all('rejected')) return 'avslas';
  if (all('adopted')) return 'bifalls';
  if (answers.some((a) => a === 'adopted' || a === 'partly')) return 'delvis';
  return answers.includes('pending') ? 'oavgjort' : 'saknas';
}

function repeats({ title, formal }: { title: string; formal: string | undefined }, other: string) {
  return (formal ?? title).toLocaleLowerCase('sv').includes(other.toLocaleLowerCase('sv'));
}

export function motionRow(
  m: Motion,
  decisions: DecisionsByReport,
  promises: number,
  today?: string,
): MotionRowData {
  // A motion without registered yrkanden has one answer as a whole: pending or missing.
  const answers =
    m.yrkanden.length === 0
      ? [commonAnswer(m, decisions, today)!]
      : m.yrkanden.map((y) => answerOf(y, decisions, m.term, today));
  const result = resultOf(answers);
  const present = ORDER.filter((a) => answers.includes(a));
  const heading = motionHeading(m);
  const answering = motionDecisions(m, decisions);
  const decision =
    answering.length > 1
      ? `Behandlas i ${countWord(answering.length, true)} beslut`
      : // A decision named as the motion says nothing new.
        answering[0] && !repeats(heading, answering[0].title)
        ? `Behandlas i beslutet ${answering[0].title}`
        : undefined;
  return {
    id: m.id,
    title: heading.title,
    designation: `${m.rm}:${m.number}`,
    ...(heading.formal && { formal: heading.formal }),
    parties: motionParties(m),
    filed: m.filed,
    result,
    // One answer for all is said as it is; different answers get the summary and their counts.
    label: present.length === 1 ? ANSWERS[present[0]!].label : MOTION_RESULT_LABELS[result],
    ...(present.length > 1 && {
      counts: present.map((a): [string, number] => [
        ANSWERS[a].label,
        answers.filter((x) => x === a).length,
      ]),
    }),
    yrkanden: m.yrkanden.length,
    ...(decision && { decision }),
    promises,
    text: [m.by, m.answers ?? '', ...answering.map((d) => d.title)].join(' '),
  };
}
