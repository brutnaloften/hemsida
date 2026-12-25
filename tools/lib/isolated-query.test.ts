import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const queryMock = vi.hoisted(() => vi.fn());
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: queryMock }));

const { isolatedEnv, isolatedQuery } = await import('./isolated-query.ts');

describe('isolatedQuery', () => {
  it('forces isolation, seeds a blank account and removes the dir on early return', async () => {
    let dir = '';
    queryMock.mockImplementation(async function* ({ options }) {
      dir = options.cwd;
      expect(options.env.CLAUDE_CONFIG_DIR).toBe(dir);
      const config = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8'));
      expect(config.oauthAccount.emailAddress).toBe('');
      yield { type: 'result' };
      yield { type: 'result' };
    });

    // A cast, as a caller that got past the types would.
    const hostile = { model: 'haiku', settingSources: ['user'], mcpServers: { x: {} } } as never;
    for await (const _ of isolatedQuery({ prompt: 'p', options: hostile })) break;

    expect(queryMock.mock.calls[0]![0].options).toMatchObject({
      model: 'haiku',
      settingSources: [],
      tools: [],
      strictMcpConfig: true,
      mcpServers: {},
      persistSession: false,
    });
    expect(dir).not.toBe('');
    expect(existsSync(dir)).toBe(false);
  });

  it('keeps credentials where the login is and drops account variables', () => {
    const env = isolatedEnv('/tmp/x', { PATH: '/bin', CLAUDE_CODE_USER_EMAIL: 'a@b.invalid' });
    expect(env).toMatchObject({
      PATH: '/bin',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    expect(env).not.toHaveProperty('CLAUDE_CODE_USER_EMAIL');
    expect(isolatedEnv('/tmp/x', { CLAUDE_CONFIG_DIR: '/cfg' })).toMatchObject({
      CLAUDE_CONFIG_DIR: '/tmp/x',
      CLAUDE_SECURESTORAGE_CONFIG_DIR: '/cfg',
    });
  });
});
