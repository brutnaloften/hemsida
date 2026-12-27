/**
 * `tools/withdrawn-props.json`: propositions the government withdrew, by designation, with the
 * skrivelse that withdrew them (hemsida-bffo, `docs/data-model.md`, "Withdrawn bills").
 */
import { z } from 'zod';

export const withdrawnPropsSchema = z.record(
  z.string().regex(/^Prop\. \d{4}\/\d{2}:\d+$/),
  z.strictObject({
    skr: z.string().regex(/^Skr\. \d{4}\/\d{2}:\d+$/),
    date: z.iso.date(),
  }),
);
