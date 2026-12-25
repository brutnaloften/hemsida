import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { evaluateCondition } from './lib/gha-expression.ts';

// The web-submission Worker's deploy workflow (bead hemsida-pbqx, docs/design/submission-flow.md
// section 4.7): inert until the owner's Cloudflare secrets exist, and given nothing else.

const text = readFileSync(
  resolve(import.meta.dirname, '..', '.github/workflows/worker-deploy.yml'),
  'utf8',
);
const doc = parse(text) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, { if?: string; steps: Array<{ id?: string; if?: string; env?: object }> }>;
};

describe('worker-deploy.yml', () => {
  it('runs only on a push to main or a manual dispatch', () => {
    expect(Object.keys(doc.on).sort()).toEqual(['push', 'workflow_dispatch']);
    expect((doc.on.push as { branches: string[] }).branches).toEqual(['main']);
  });

  it('has read-only repository permissions', () => {
    expect(doc.permissions).toEqual({ contents: 'read' });
  });

  it('references no secret but the two Cloudflare ones', () => {
    const secrets = new Set([...text.matchAll(/secrets\.([A-Z0-9_]+)/g)].map((m) => m[1]));
    expect([...secrets].sort()).toEqual(['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']);
    expect(text).not.toMatch(/ANTHROPIC|RIKSDAG_PR_TOKEN|GITHUB_APP_PRIVATE_KEY|TURNSTILE_SECRET/);
  });

  it('skips every step after the setup check while the secrets are missing', () => {
    const [job] = Object.values(doc.jobs);
    const [first, ...rest] = job!.steps;
    expect(first!.id).toBe('setup');
    expect(rest.length).toBeGreaterThan(0);
    for (const step of rest) {
      expect(step.if, JSON.stringify(step)).toBeTypeOf('string');
      const ctx = (ready: string) => ({ steps: { setup: { outputs: { ready } } } });
      expect(evaluateCondition(step.if!, ctx('false'))).toBe(false);
      expect(evaluateCondition(step.if!, ctx(''))).toBe(false);
      expect(evaluateCondition(step.if!, ctx('true'))).toBe(true);
    }
  });

  it('never persists the checkout credential', () => {
    expect(text).toMatch(/persist-credentials: false/);
  });
});
