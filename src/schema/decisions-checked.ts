/**
 * `src/data/<term>/decisions-checked-unlinked.json`: contested decisions with no linked promise that
 * the reverse check has judged against their closest promises (tools/reverse-check.ts,
 * docs/data-model.md, "Decisions checked for a missing link"). No entry has a linked promise.
 */
import { z } from 'zod';

export const checkedUnlinkedSchema = z.array(
  z.strictObject({
    /** The decision's id. */
    id: z.string().min(1),
    /** The day it was checked. */
    checked: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** The promises whose pair with the decision the judge read. */
    promises: z.array(z.string().min(1)),
    /**
     * Promises the judge found to be about the decision that still got no evidence (a budget
     * promise, or a judgement apply-links does not take). Absent: nothing was found.
     */
    related: z.array(z.string().min(1)).min(1).optional(),
  }),
);
export type CheckedUnlinked = z.infer<typeof checkedUnlinkedSchema>;
