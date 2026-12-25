/**
 * The web-submission settings as the site's pages see them at build time
 * (`./web-submission-config.mjs`). Every entry point checks `webSubmissions.enabled` and keeps its
 * GitHub link while it is false.
 */
import { webSubmissionConfig } from './web-submission-config.mjs';

export const webSubmissions = webSubmissionConfig(process.env, { dev: import.meta.env.DEV });
