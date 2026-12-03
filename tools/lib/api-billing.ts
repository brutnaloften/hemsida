/**
 * Narrow, explicit exception to the project's "never set ANTHROPIC_API_KEY" rule (hemsida-4np.21.3):
 * the `claude` judge/scorer kinds deliberately refuse to run with that env var set, so that interactive
 * and local runs always go through the subscription login (`claude login`) rather than surprise
 * per-token billing. The automated CI pipeline (hemsida-4np.21.8) is the one place that is meant to bill
 * per token, through the new `api` judge kinds. `assertCiApiBilling` is the single gate both go through:
 * it throws unless every one of four conditions holds, and each failure says which one and why the gate
 * exists, so a developer who stumbles into `--ci-api-billing` locally understands immediately.
 *
 * The price table below turns a Messages API response's real token usage into a real cost, so
 * `--max-cost` caps actual spend instead of an estimate.
 */

export interface AssertCiApiBillingOptions {
  /** Whether the CLI flag (e.g. `--ci-api-billing`) was passed. */
  flag: boolean;
  env?: Record<string, string | undefined>;
}

const GATE_REASON =
  'this gate exists so that only the automated CI workflow can bill the Anthropic API per token; ' +
  'local and interactive runs must use the `claude` judge kind (the subscription login via `claude login`) instead';

/**
 * Throws unless ALL of these hold: the `--ci-api-billing` CLI flag was passed, env
 * `BRUTNA_CI_API_BILLING === '1'`, env `GITHUB_ACTIONS === 'true'`, and `ANTHROPIC_API_KEY` is set.
 * Each condition is checked (and reported) independently so a single missing one is unambiguous.
 */
export function assertCiApiBilling({ flag, env = process.env }: AssertCiApiBillingOptions): void {
  if (!flag) {
    throw new Error(`api-billing gate: --ci-api-billing was not passed; ${GATE_REASON}`);
  }
  if (env.BRUTNA_CI_API_BILLING !== '1') {
    throw new Error(
      `api-billing gate: env BRUTNA_CI_API_BILLING is not '1' (got ${JSON.stringify(env.BRUTNA_CI_API_BILLING ?? null)}); ${GATE_REASON}`,
    );
  }
  if (env.GITHUB_ACTIONS !== 'true') {
    throw new Error(
      `api-billing gate: env GITHUB_ACTIONS is not 'true' (got ${JSON.stringify(env.GITHUB_ACTIONS ?? null)}); this path only runs inside the CI workflow; ${GATE_REASON}`,
    );
  }
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error(`api-billing gate: ANTHROPIC_API_KEY is not set; ${GATE_REASON}`);
  }
}

// ---- real-usage pricing ----

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok: number;
  cacheWritePerMTok: number;
}

/**
 * Cache reads and writes scale off the input price when a model's own rate isn't listed (standard
 * Anthropic ratios). The write ratio is the 5-minute ephemeral cache rate; a 1-hour cache write is
 * priced higher (about 2x input) — reconcile this if a 1-hour cache is ever used here.
 */
const CACHE_READ_RATIO = 0.1;
const CACHE_WRITE_RATIO = 1.25;

function priced(inputPerMTok: number, outputPerMTok: number): ModelPrice {
  return {
    inputPerMTok,
    outputPerMTok,
    cacheReadPerMTok: inputPerMTok * CACHE_READ_RATIO,
    cacheWritePerMTok: inputPerMTok * CACHE_WRITE_RATIO,
  };
}

/**
 * USD per million tokens (Anthropic first-party API rates, as of the model prices documented in
 * `docs/riksdag-linking.md`'s "SFS coverage judge" section — update both when a price changes).
 */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  'claude-opus-5-5': priced(4, 20),
  'claude-opus-5': priced(5, 25),
  'claude-sonnet-5-5': priced(2, 10),
  'claude-sonnet-5': priced(2, 10),
  'claude-haiku-5-5': priced(0.1, 0.5),
  'claude-haiku-4-5': priced(1, 5),
};

/** Throws for a model with no price table entry, rather than silently under- or over-billing it. */
export function priceForModel(model: string): ModelPrice {
  const price = MODEL_PRICES[model];
  if (!price) {
    throw new Error(
      `api-billing: no price table entry for model "${model}"; add one to tools/lib/api-billing.ts before billing against it`,
    );
  }
  return price;
}

/** The subset of a Messages API response's `usage` the cost needs. */
export interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Real cost from a Messages API response's token usage, at the per-model price table above. */
export function costUsdFromUsage(model: string, usage: ApiUsage): number {
  const price = priceForModel(model);
  const perTok = (n: number, rate: number) => (n * rate) / 1e6;
  return (
    perTok(usage.input_tokens, price.inputPerMTok) +
    perTok(usage.output_tokens, price.outputPerMTok) +
    perTok(usage.cache_read_input_tokens ?? 0, price.cacheReadPerMTok) +
    perTok(usage.cache_creation_input_tokens ?? 0, price.cacheWritePerMTok)
  );
}
