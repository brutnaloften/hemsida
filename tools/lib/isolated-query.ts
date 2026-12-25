/**
 * The only place in tools/ that calls the Agent SDK's `query()`. The local-login judges read
 * untrusted text, so each call must carry nothing about the person running it (hemsida-k52r):
 *
 * - no built-in tools, no MCP connectors (`strictMcpConfig`, hemsida-3qt9), no filesystem settings;
 * - no CLAUDE.md or auto-memory;
 * - no account email. The CLI adds it from `oauthAccount` in `<config dir>/.claude.json`, and there
 *   is no switch for that. So each call gets a fresh, empty config dir with a placeholder account
 *   whose email is blank. The placeholder looks complete and fresh, so the CLI does not fetch the
 *   real profile.
 *
 * The login itself is untouched: `CLAUDE_SECURESTORAGE_CONFIG_DIR` keeps credentials, and the
 * token-refresh lock, where the interactive session has them. These are undocumented CLI
 * internals: re-probe after upgrading `@anthropic-ai/claude-agent-sdk`.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';

/** Options the wrapper owns; a caller cannot set them. */
type OwnedOption =
  | 'settingSources'
  | 'tools'
  | 'strictMcpConfig'
  | 'mcpServers'
  | 'persistSession'
  | 'cwd'
  | 'env';

const PLACEHOLDER_UUID = '00000000-0000-0000-0000-000000000000';
const PLACEHOLDER_DATE = '2000-01-01T00:00:00Z';

function placeholderConfig(): string {
  return JSON.stringify({
    oauthAccount: {
      accountUuid: PLACEHOLDER_UUID,
      organizationUuid: PLACEHOLDER_UUID,
      emailAddress: '',
      billingType: 'none',
      accountCreatedAt: PLACEHOLDER_DATE,
      subscriptionCreatedAt: PLACEHOLDER_DATE,
      ccOnboardingFlags: {},
      profileFetchedAt: Date.now(),
    },
  });
}

export function isolatedEnv(
  configDir: string,
  env: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  const isolated: Record<string, string | undefined> = {
    ...env,
    CLAUDE_CONFIG_DIR: configDir,
    // Empty means the default ~/.claude.
    CLAUDE_SECURESTORAGE_CONFIG_DIR:
      env.CLAUDE_SECURESTORAGE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR ?? '',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
    CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL: '1',
  };
  delete isolated.CLAUDE_CODE_USER_EMAIL;
  delete isolated.CLAUDE_CODE_ACCOUNT_UUID;
  delete isolated.CLAUDE_CODE_ORGANIZATION_UUID;
  return isolated;
}

export async function* isolatedQuery({
  prompt,
  options,
}: {
  prompt: string;
  options: Omit<Options, OwnedOption>;
}): AsyncGenerator<SDKMessage, void> {
  const dir = mkdtempSync(join(tmpdir(), 'claude-judge-'));
  try {
    writeFileSync(join(dir, '.claude.json'), placeholderConfig(), { mode: 0o600 });
    yield* query({
      prompt,
      options: {
        ...options,
        settingSources: [],
        tools: [],
        strictMcpConfig: true, // `tools: []` removes built-ins only, not MCP connectors
        mcpServers: {},
        persistSession: false,
        cwd: dir,
        env: isolatedEnv(dir),
      },
    });
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // A leftover temp dir must not fail a finished judgement.
    }
  }
}
