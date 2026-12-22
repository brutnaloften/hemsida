/** The project's GitHub repository. The only place in `src/` that spells out its URL. */
export const REPO_URL = 'https://github.com/brutnaloften/hemsida';

/** The issue form visitor submissions go through (docs/user-submissions.md). */
export const SUBMISSION_TEMPLATE = 'submit-promise-or-evidence.yml';

/**
 * The `submission_type` dropdown options of that form, duplicated here so the site does not pull
 * `tools/` into its bundle. `promise-page.test.ts` fails if they drift from the YAML.
 */
export const SUBMISSION_TYPE_OPTIONS = {
  evidence: 'Nytt belägg för ett befintligt löfte',
  promise: 'Nytt löfte',
} as const;

/** The submission form, with fields prefilled by field id. */
export function submissionUrl(fields: Record<string, string>): string {
  const params = new URLSearchParams({ template: SUBMISSION_TEMPLATE, ...fields });
  return `${REPO_URL}/issues/new?${params.toString()}`;
}

/** Shown wherever a link leads to the submission form, so visitors know before they leave. */
export const SUBMISSION_NOTICE =
  'Öppnas på GitHub. Du behöver ett konto, och det du skriver blir offentligt.';
