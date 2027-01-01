/**
 * Model-written text about a decision, in `src/data/<term>/decision-texts/<id>.json`, apart from the
 * facts files so a facts rebuild never touches it (docs/data-model.md, "Decision texts"). Each part
 * carries its own `basis`; a part whose basis no longer matches the decision is not shown.
 */
import { z } from 'zod';
import { BASIS_PATTERN } from './basis.ts';

export const decisionHeadlineSchema = z.strictObject({
  /** "Riksdagen sänker …", shown while the decision applies. */
  present: z.string().min(1),
  /** The same sentence in the past tense, shown once the decision has ended. */
  past: z.string().min(1),
  /** `decisionTextBasis` of the decision it was written from. */
  basis: z.string().regex(BASIS_PATTERN),
  /** The model that wrote it. */
  model: z.string().min(1),
});
export type DecisionHeadline = z.infer<typeof decisionHeadlineSchema>;

const paragraph = z.string().min(1);
const cites = z.array(z.string().min(1)).min(1);

/** The Analys section. A section with nothing to say is absent, and all may be. */
export const decisionAnalysisSchema = z.strictObject({
  /** "Vad beslutet betyder": what changes, and what the bill says it costs or does. */
  meaning: z.strictObject({ paragraphs: z.array(paragraph).min(1).max(2), cites }).optional(),
  /** "Löftena och rösterna": the linked promises against how their parties vote. */
  votes: z.strictObject({ text: paragraph }).optional(),
  /** What the opposition wants instead, from its reservations. */
  opposition: z.strictObject({ text: paragraph, cites }).optional(),
  /** `decisionAnalysisBasis` of the decision and its linked promises. */
  basis: z.string().regex(BASIS_PATTERN),
  /** The model that wrote it. */
  model: z.string().min(1),
});
export type DecisionAnalysis = z.infer<typeof decisionAnalysisSchema>;

export const decisionTextSchema = z.strictObject({
  id: z.string().regex(/^\d{4}(-\d{2})?-[a-z0-9]+$/, 'expected <rm>-<beteckning>'),
  headline: decisionHeadlineSchema.optional(),
  analysis: decisionAnalysisSchema.optional(),
});
export type DecisionText = z.infer<typeof decisionTextSchema>;
