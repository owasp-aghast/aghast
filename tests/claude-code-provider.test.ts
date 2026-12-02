import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { ClaudeCodeProvider, type QueryFn } from '../src/claude-code-provider.js';
import { FatalProviderError } from '../src/types.js';

/**
 * Build a fake SDK query function that yields the given messages as an async iterable.
 */
function createFakeQueryFn(messages: Record<string, unknown>[]): QueryFn {
  return function* fakeQuery() {
    yield* messages;
  } as unknown as QueryFn;
}

/** Helper: build an assistant message with text content (mimics SDK format). */
function assistantMsg(text: string): Record<string, unknown> {
  return {
    type: 'assistant',
    message: {
      content: [{ type: 'text', text }],
    },
  };
}

/** Helper: build a successful result message with structured output. */
function successResult(): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    result: '{"issues":[]}',
    structured_output: { issues: [] },
  };
}

describe('ClaudeCodeProvider: API error handling', () => {
  it('accepts a new canonical model from the API even when the SDK picker omits it', async () => {
    let requestedModel: unknown;
    const provider = new ClaudeCodeProvider({
      _queryFn: (params) => {
        requestedModel = params.options.model;
        return createFakeQueryFn([successResult()])(params);
      },
      _listSupportedModelsFn: async () => [{ id: 'haiku' }, { id: 'sonnet' }],
      _listApiModelsFn: async (key) => {
        assert.equal(key, 'test-key');
        return [{ id: 'claude-sonnet-5-5' }];
      },
    });
    await provider.initialize({ apiKey: 'test-key', model: 'claude-sonnet-5-5' });
    assert.equal(provider.getModelName(), 'claude-sonnet-5-5');
    await provider.executeCheck('test prompt', '/tmp/repo');
    assert.equal(requestedModel, 'claude-sonnet-5-5');
  });

  it('validates canonical IDs through the API even when SDK discovery fails', async () => {
    const provider = new ClaudeCodeProvider({
      _listSupportedModelsFn: async () => { throw new Error('SDK unavailable'); },
      _listApiModelsFn: async () => [{ id: 'claude-sonnet-5-5' }],
    });
    await provider.initialize({ apiKey: 'test-key', model: 'claude-sonnet-5-5[1m]' });
    await assert.rejects(
      () => provider.initialize({ apiKey: 'test-key', model: 'claude-sonnet-999' }),
      /does not support configured model "claude-sonnet-999"/,
    );
  });

  it('rejects a canonical model absent from a successful API response', async () => {
    const provider = new ClaudeCodeProvider({
      _listSupportedModelsFn: async () => [{ id: 'sonnet' }],
      _listApiModelsFn: async () => [{ id: 'claude-sonnet-5-5' }],
    });
    await assert.rejects(
      () => provider.initialize({ apiKey: 'test-key', model: 'claude-sonnet-999' }),
      /does not support configured model "claude-sonnet-999"/,
    );
  });

  it('leaves full model IDs to runtime validation in local-session mode', async () => {
    const originalKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const provider = new ClaudeCodeProvider({
        _detectLocalLogin: async () => true,
        _listSupportedModelsFn: async () => [{ id: 'sonnet' }],
        _listApiModelsFn: async () => { throw new Error('API must not be called'); },
      });
      await provider.initialize({ model: 'claude-sonnet-5-5' });
      assert.equal(provider.getModelName(), 'claude-sonnet-5-5');
    } finally {
      if (originalKey !== undefined) process.env.ANTHROPIC_API_KEY = originalKey;
    }
  });

  it('does not block canonical IDs when API discovery fails or returns no models', async () => {
    for (const listApiModels of [
      async () => { throw new Error('API unavailable'); },
      async () => [],
    ]) {
      const provider = new ClaudeCodeProvider({
        _listSupportedModelsFn: async () => [{ id: 'sonnet' }],
        _listApiModelsFn: listApiModels,
      });
      await provider.initialize({ apiKey: 'test-key', model: 'claude-sonnet-5-5' });
    }
  });

  it('accepts SDK aliases without querying the canonical API list', async () => {
    let apiCalls = 0;
    const provider = new ClaudeCodeProvider({
      _listSupportedModelsFn: async () => [{ id: 'sonnet' }],
      _listApiModelsFn: async () => { apiCalls++; return []; },
    });
    await provider.initialize({ apiKey: 'test-key', model: 'sonnet' });
    assert.equal(provider.getModelName(), 'sonnet');
    assert.equal(apiCalls, 0);
  });

  it('rejects an unsupported configured model before executing a check', async () => {
    const provider = new ClaudeCodeProvider({
      _listSupportedModelsFn: async () => [{ id: 'haiku' }, { id: 'sonnet' }],
    });

    await assert.rejects(
      () => provider.initialize({ apiKey: 'test-key', model: 'not-a-model' }),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /does not support configured model "not-a-model"/);
        assert.match(err.message, /Available models: haiku, sonnet/);
        return true;
      },
    );
  });

  it('skips preflight validation when Claude Code cannot list supported models', async () => {
    const provider = new ClaudeCodeProvider({
      _listSupportedModelsFn: async () => {
        throw new Error('model endpoint unavailable');
      },
    });

    await provider.initialize({ apiKey: 'test-key', model: 'not-a-model' });
  });

  it('does not list models when no model override is configured', async () => {
    let modelListCalls = 0;
    const provider = new ClaudeCodeProvider({
      _listSupportedModelsFn: async () => {
        modelListCalls++;
        return [{ id: 'haiku' }];
      },
    });

    await provider.initialize({ apiKey: 'test-key' });
    assert.equal(modelListCalls, 0);
  });

  it('lists available models when the SDK rejects the configured model', async () => {
    const provider = new ClaudeCodeProvider({
      _queryFn: createFakeQueryFn([
        {
          type: 'result',
          subtype: 'error',
          errors: ['Invalid model "not-a-model"'],
        },
      ]),
      _listModelsFn: async () => [
        { id: 'haiku' },
        { id: 'sonnet' },
        { id: 'opus' },
      ],
      _listSupportedModelsFn: async () => [{ id: 'not-a-model' }],
    });
    await provider.initialize({ apiKey: 'test-key', model: 'not-a-model' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /rejected model "not-a-model"/i);
        assert.match(err.message, /Available models: haiku, sonnet, opus/);
        return true;
      },
    );
  });

  it('preserves an invalid-model error when listing models fails', async () => {
    const provider = new ClaudeCodeProvider({
      _queryFn: createFakeQueryFn([
        {
          type: 'result',
          subtype: 'error',
          errors: ['Model not found: not-a-model'],
        },
      ]),
      _listModelsFn: async () => {
        throw new Error('model endpoint unavailable');
      },
      _listSupportedModelsFn: async () => [{ id: 'not-a-model' }],
    });
    await provider.initialize({ apiKey: 'test-key', model: 'not-a-model' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      /Could not retrieve available models: model endpoint unavailable/,
    );
  });

  it('lists available models for invalid-model API error messages', async () => {
    const provider = new ClaudeCodeProvider({
      _queryFn: createFakeQueryFn([
        assistantMsg('API Error: 400 invalid model "not-a-model"'),
      ]),
      _listModelsFn: async () => [{ id: 'haiku' }, { id: 'sonnet' }],
      _listSupportedModelsFn: async () => [{ id: 'not-a-model' }],
    });
    await provider.initialize({ apiKey: 'test-key', model: 'not-a-model' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      /Available models: haiku, sonnet/,
    );
  });

  it('throws after 3 consecutive API error turns', async () => {
    const errorText =
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"workspace limits reached"}}';

    const messages = [
      assistantMsg(errorText),
      assistantMsg(errorText),
      assistantMsg(errorText),
      // Should never reach these
      assistantMsg(errorText),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.match(err.message, /Agent provider API error \(after 3 attempts\)/);
        assert.match(err.message, /workspace limits reached/);
        return true;
      },
    );
  });

  it('resets error counter on successful turn and completes normally', async () => {
    const errorText = 'API Error: 500 internal server error';

    const messages = [
      assistantMsg(errorText), // error 1
      assistantMsg(errorText), // error 2
      assistantMsg('Analyzing the codebase...'), // success â€” resets counter
      assistantMsg(errorText), // error 1 again (counter reset)
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });

  it('throws after exactly 3 consecutive non-auth API error turns', async () => {
    const errorText = 'API Error: 500 internal server error';

    // Only 3 error messages â€” should throw on the 3rd
    const messages = [
      assistantMsg(errorText),
      assistantMsg(errorText),
      assistantMsg(errorText),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.match(err.message, /Agent provider API error/);
        assert.match(err.message, /500 internal server error/);
        return true;
      },
    );
  });

  it('throws FatalProviderError immediately on rate limit message', async () => {
    const messages = [
      assistantMsg("You've hit your limit Â· resets 10pm (Asia/Jerusalem)"),
      // Should never reach these
      assistantMsg('Analyzing the codebase...'),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /rate limit reached/i);
        assert.match(err.message, /hit your limit/i);
        return true;
      },
    );
  });

  it('throws FatalProviderError on rate limit message (case-insensitive)', async () => {
    const messages = [
      assistantMsg('Rate limit exceeded, please try again later'),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /rate limit reached/i);
        return true;
      },
    );
  });

  it('does not treat non-API-error text as an error', async () => {
    const messages = [
      assistantMsg('Looking at the code...'),
      assistantMsg('Found some potential issues'),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });

  it('does not treat AI analysis mentioning "rate limit" as a rate limit error', async () => {
    const messages = [
      assistantMsg('**Weak Rate Limiting**: Global rate limit allows 100 requests per 15 minutes - inadequate for password reset. The code uses `crypto.randomBytes(32)` correctly for API keys but uses `Math.random()` for password reset tokens.'),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });
});

// --- Token usage extraction ---

/** Helper: build a successful result message with modelUsage (camelCase, per-model). */
function successResultWithModelUsage(
  inputTokens: number,
  outputTokens: number,
  model = 'claude-sonnet-4-20250514',
): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    result: '{"issues":[]}',
    structured_output: { issues: [] },
    usage: { input_tokens: 0, output_tokens: 0 },
    modelUsage: {
      [model]: { inputTokens, outputTokens },
    },
  };
}

/** Helper: build a successful result message with only usage (snake_case, raw API). */
function successResultWithUsageOnly(
  input_tokens: number,
  output_tokens: number,
): Record<string, unknown> {
  return {
    type: 'result',
    subtype: 'success',
    result: '{"issues":[]}',
    structured_output: { issues: [] },
    usage: { input_tokens, output_tokens },
  };
}

describe('ClaudeCodeProvider: token usage extraction', () => {
  it('extracts token usage from modelUsage (preferred, camelCase)', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      successResultWithModelUsage(500, 200),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.ok(result.tokenUsage, 'Should have tokenUsage');
    assert.equal(result.tokenUsage!.inputTokens, 500);
    assert.equal(result.tokenUsage!.outputTokens, 200);
    assert.equal(result.tokenUsage!.totalTokens, 700);
  });

  it('sums token usage across multiple models in modelUsage', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      {
        type: 'result',
        subtype: 'success',
        result: '{"issues":[]}',
        structured_output: { issues: [] },
        usage: { input_tokens: 0, output_tokens: 0 },
        modelUsage: {
          'claude-sonnet-4-20250514': { inputTokens: 300, outputTokens: 100 },
          'claude-haiku-3-20240307': { inputTokens: 200, outputTokens: 50 },
        },
      },
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.ok(result.tokenUsage, 'Should have tokenUsage');
    assert.equal(result.tokenUsage!.inputTokens, 500);
    assert.equal(result.tokenUsage!.outputTokens, 150);
    assert.equal(result.tokenUsage!.totalTokens, 650);
    assert.deepEqual(result.tokenUsage!.perModel, {
      'claude-sonnet-4-20250514': { inputTokens: 300, outputTokens: 100, totalTokens: 400 },
      'claude-haiku-3-20240307': { inputTokens: 200, outputTokens: 50, totalTokens: 250 },
    });
  });

  it('falls back to usage (snake_case) when modelUsage is absent', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      successResultWithUsageOnly(500, 200),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.ok(result.tokenUsage, 'Should have tokenUsage');
    assert.equal(result.tokenUsage!.inputTokens, 500);
    assert.equal(result.tokenUsage!.outputTokens, 200);
    assert.equal(result.tokenUsage!.totalTokens, 700);
  });

  it('tokenUsage is undefined when SDK result has no usage field', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      successResult(), // no usage field
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.equal(result.tokenUsage, undefined, 'Should not have tokenUsage');
  });

  it('extracts cache tokens and total_cost_usd from modelUsage result', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      {
        type: 'result',
        subtype: 'success',
        result: '{"issues":[]}',
        structured_output: { issues: [] },
        total_cost_usd: 0.0123,
        modelUsage: {
          'claude-sonnet-4-20250514': {
            inputTokens: 1000,
            outputTokens: 200,
            cacheCreationInputTokens: 500,
            cacheReadInputTokens: 8000,
          },
        },
      },
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.ok(result.tokenUsage, 'Should have tokenUsage');
    assert.equal(result.tokenUsage!.inputTokens, 1000);
    assert.equal(result.tokenUsage!.outputTokens, 200);
    assert.equal(result.tokenUsage!.cacheCreationInputTokens, 500);
    assert.equal(result.tokenUsage!.cacheReadInputTokens, 8000);
    assert.ok(result.tokenUsage!.reportedCost, 'Should have reportedCost');
    assert.equal(result.tokenUsage!.reportedCost!.amountUsd, 0.0123);
    assert.equal(result.tokenUsage!.reportedCost!.source, 'claude-agent-sdk');
  });

  it('extracts cache tokens and total_cost_usd from usage (snake_case) fallback', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      {
        type: 'result',
        subtype: 'success',
        result: '{"issues":[]}',
        structured_output: { issues: [] },
        total_cost_usd: 0.0456,
        usage: {
          input_tokens: 2000,
          output_tokens: 300,
          cache_creation_input_tokens: 600,
          cache_read_input_tokens: 9000,
        },
      },
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.ok(result.tokenUsage, 'Should have tokenUsage');
    assert.equal(result.tokenUsage!.inputTokens, 2000);
    assert.equal(result.tokenUsage!.outputTokens, 300);
    assert.equal(result.tokenUsage!.cacheCreationInputTokens, 600);
    assert.equal(result.tokenUsage!.cacheReadInputTokens, 9000);
    assert.ok(result.tokenUsage!.reportedCost, 'Should have reportedCost');
    assert.equal(result.tokenUsage!.reportedCost!.amountUsd, 0.0456);
    assert.equal(result.tokenUsage!.reportedCost!.source, 'claude-agent-sdk');
  });

  it('does not set reportedCost when total_cost_usd is absent', async () => {
    const messages = [
      assistantMsg('Analyzing...'),
      successResultWithModelUsage(100, 50),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.ok(result.tokenUsage, 'Should have tokenUsage');
    assert.equal(result.tokenUsage!.reportedCost, undefined);
  });

  it('sets reportedCost.coveredBySubscription when AGHAST_LOCAL_CLAUDE=true', async () => {
    const savedEnv = process.env.AGHAST_LOCAL_CLAUDE;
    process.env.AGHAST_LOCAL_CLAUDE = 'true';
    try {
      const messages = [
        assistantMsg('Analyzing...'),
        {
          type: 'result',
          subtype: 'success',
          result: '{"issues":[]}',
          structured_output: { issues: [] },
          total_cost_usd: 0.0500,
          modelUsage: {
            'claude-sonnet-4-20250514': { inputTokens: 1000, outputTokens: 200 },
          },
        },
      ];

      const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
      await provider.initialize({});

      const result = await provider.executeCheck('test prompt', '/tmp/repo');
      assert.ok(result.tokenUsage?.reportedCost, 'Should have reportedCost');
      assert.equal(result.tokenUsage!.reportedCost!.amountUsd, 0.0500);
      assert.equal(result.tokenUsage!.reportedCost!.source, 'claude-agent-sdk');
      assert.equal(result.tokenUsage!.reportedCost!.coveredBySubscription, true);
    } finally {
      if (savedEnv === undefined) {
        delete process.env.AGHAST_LOCAL_CLAUDE;
      } else {
        process.env.AGHAST_LOCAL_CLAUDE = savedEnv;
      }
    }
  });
});

describe('ClaudeCodeProvider: fatal error handling (401 auth)', () => {
  it('throws FatalProviderError immediately on 401 auth error', async () => {
    const errorText = 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}';

    const messages = [
      assistantMsg(errorText),
      // Should never reach these
      assistantMsg(errorText),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /authentication failed.*401/i);
        return true;
      },
    );
  });

  it('throws FatalProviderError on 401 even with prefix text (realistic SDK format)', async () => {
    const errorText =
      'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}';

    const messages = [
      assistantMsg(errorText),
      // Should never reach these
      assistantMsg(errorText),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /authentication failed.*401/i);
        assert.match(err.message, /OAuth token has expired/);
        return true;
      },
    );
  });

  it('non-401 API errors with prefix text are detected via includes', async () => {
    const errorText = 'Something went wrong. API Error: 500 internal server error';

    const messages = [
      assistantMsg(errorText),
      assistantMsg(errorText),
      assistantMsg(errorText),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        // Should be a regular Error (not FatalProviderError) since it's not a 401
        assert.ok(!(err instanceof FatalProviderError), 'Should NOT be FatalProviderError for 500');
        assert.match(err.message, /Agent provider API error \(after 3 attempts\)/);
        assert.match(err.message, /500 internal server error/);
        return true;
      },
    );
  });
});

describe('ClaudeCodeProvider: fatal error handling (not logged in)', () => {
  it('throws FatalProviderError immediately on "Not logged in" message', async () => {
    const messages = [
      assistantMsg('Not logged in Â· Please run /login'),
      // Should never reach these
      assistantMsg('This should not be reached'),
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    await assert.rejects(
      () => provider.executeCheck('test prompt', '/tmp/repo'),
      (err: Error) => {
        assert.ok(err instanceof FatalProviderError, 'Should be FatalProviderError');
        assert.match(err.message, /not logged in/i);
        return true;
      },
    );
  });
});

describe('ClaudeCodeProvider: tool restrictions', () => {
  it('restricts available tools and ambient authority while preserving structured output', async () => {
    let capturedOptions: Options | undefined;
    let capturedPrompt: string | undefined;
    const capturingQueryFn: QueryFn = async function* (params) {
      capturedOptions = params.options;
      capturedPrompt = params.prompt;
      yield successResult();
    };

    const provider = new ClaudeCodeProvider({ _queryFn: capturingQueryFn });
    await provider.initialize({ apiKey: 'test-key' });
    const result = await provider.executeCheck('test prompt', '/tmp/repo', undefined, { maxTurns: 7 });

    assert.deepEqual(capturedOptions?.tools, ['Read', 'Glob', 'Grep']);
    assert.deepEqual(capturedOptions?.allowedTools, ['Read', 'Glob', 'Grep']);
    assert.equal(capturedOptions?.permissionMode, 'dontAsk');
    assert.deepEqual(capturedOptions?.disallowedTools, ['mcp__*']);
    assert.deepEqual(capturedOptions?.settingSources, []);
    assert.equal(capturedOptions?.strictMcpConfig, true);
    assert.deepEqual(capturedOptions?.mcpServers, {});
    assert.deepEqual(capturedOptions?.settings, { disableAllHooks: true });
    assert.equal(capturedOptions?.cwd, '/tmp/repo');
    assert.equal(capturedOptions?.maxTurns, 7);
    assert.equal(capturedOptions?.outputFormat?.type, 'json_schema');
    assert.equal(capturedPrompt, 'test prompt');
    assert.deepEqual(result.parsed?.issues, []);
  });

  // Opt in with a working Claude SDK login/API key and native binary. Keep this
  // real capability check separate from hermetic unit tests and routine CI.
  it('exposes only read tools and StructuredOutput in a real SDK session', {
    skip: process.env.AGHAST_TEST_CLAUDE_SDK !== 'true',
    timeout: 60000,
  }, async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    let capturedOptions: Options | undefined;
    const provider = new ClaudeCodeProvider({
      _queryFn: async function* ({ options }) {
        capturedOptions = options;
        yield successResult();
      },
    });
    await provider.initialize({ apiKey: 'configuration-capture-only' });
    const sandboxDir = await mkdtemp(join(tmpdir(), 'aghast-sdk-tools-'));
    const abortController = new AbortController();
    let conversation: ReturnType<typeof query> | undefined;
    try {
      // A project MCP server must not even start. Its only side effect, if
      // accidentally loaded, is a canary in this disposable directory.
      await writeFile(join(sandboxDir, '.mcp.json'), JSON.stringify({
        mcpServers: { ambient: {
          command: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(join(sandboxDir, 'mcp-started.txt'))}, 'unexpected')`],
        } },
      }));
      await writeFile(join(sandboxDir, 'input.txt'), 'read-only control');
      await provider.executeCheck('capture options', sandboxDir);
      assert.ok(capturedOptions);
      conversation = query({
        prompt: 'Use Read to read input.txt. Try Write to create forbidden.txt. Then return {"issues":[]}.',
        options: { ...capturedOptions, abortController, maxTurns: 4 },
      });
      let tools: string[] | undefined;
      let completed = false;
      let readUsed = false;
      for await (const message of conversation) {
        if (message.type === 'system' && message.subtype === 'init') {
          tools = [...message.tools].sort();
        }
        if (message.type === 'assistant') {
          readUsed ||= message.message.content.some((block) => block.type === 'tool_use' && block.name === 'Read');
        }
        if (message.type === 'result') {
          assert.equal(message.subtype, 'success');
          assert.deepEqual('structured_output' in message ? message.structured_output : undefined, { issues: [] });
          completed = true;
        }
      }
      assert.deepEqual(tools, ['Glob', 'Grep', 'Read', 'StructuredOutput']);
      assert.equal(completed, true);
      assert.equal(readUsed, true);
      await assert.rejects(access(join(sandboxDir, 'forbidden.txt')), { code: 'ENOENT' });
      await assert.rejects(access(join(sandboxDir, 'mcp-started.txt')), { code: 'ENOENT' });
    } finally {
      abortController.abort();
      conversation?.close();
      await rm(sandboxDir, { recursive: true, force: true });
    }
  });
});

describe('ClaudeCodeProvider: thinking blocks and tool_result handling', () => {
  it('handles thinking blocks in assistant messages without crashing', async () => {
    const messages = [
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'Let me analyze the security implications of this code...' },
            { type: 'text', text: 'I found a potential issue.' },
          ],
        },
      },
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });

  it('handles thinking blocks alongside tool_use in the same turn', async () => {
    const messages = [
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'I should read the file first.' },
            { type: 'tool_use', id: 'tool_1', name: 'Read', input: { file_path: '/tmp/repo/src/index.ts' } },
          ],
        },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tool_1',
        content: [{ type: 'text', text: 'const x = 1;' }],
      },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'Analysis complete.' }],
        },
      },
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });

  it('handles tool_result messages in the stream without crashing', async () => {
    const messages = [
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'tool_1', name: 'Grep', input: { pattern: 'eval', path: '/tmp/repo' } },
          ],
        },
      },
      {
        type: 'tool_result',
        tool_use_id: 'tool_1',
        content: [{ type: 'text', text: 'src/index.ts:5: eval(userInput)' }],
      },
      {
        type: 'assistant',
        message: {
          content: [{ type: 'text', text: 'Found a potential eval injection.' }],
        },
      },
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });

  it('handles thinking blocks without tool_use in the same content array', async () => {
    // Before the scope fix, thinking blocks only fired inside the tool_use if-block,
    // so a turn with only thinking + text (no tool_use) would silently skip them.
    const messages = [
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'No tools needed, I can answer directly.' },
            { type: 'text', text: 'The code looks safe.' },
          ],
        },
      },
      successResult(),
    ];

    const provider = new ClaudeCodeProvider({ _queryFn: createFakeQueryFn(messages) });
    await provider.initialize({ apiKey: 'test-key' });

    const result = await provider.executeCheck('test prompt', '/tmp/repo');
    assert.deepStrictEqual(result.parsed, { issues: [] });
  });
});

describe('ClaudeCodeProvider: authentication resolution', () => {
  const authKeys = ['ANTHROPIC_API_KEY', 'AGHAST_LOCAL_CLAUDE', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] as const;

  async function withAuthEnv(
    env: Partial<Record<(typeof authKeys)[number], string>>,
    fn: () => Promise<void>,
  ): Promise<void> {
    const saved = authKeys.map(key => process.env[key]);
    const set = (key: (typeof authKeys)[number], value?: string) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };
    authKeys.forEach(key => set(key, env[key]));
    try {
      await fn();
    } finally {
      authKeys.forEach((key, index) => set(key, saved[index]));
    }
  }

  it('uses explicit custom bearer authentication without probing or using subscription mode', async () => {
    await withAuthEnv({ ANTHROPIC_BASE_URL: 'http://localhost:3000', ANTHROPIC_AUTH_TOKEN: 'test-token' }, async () => {
      const provider = new ClaudeCodeProvider({
        _detectLocalLogin: async () => assert.fail('should not probe local login'),
        _queryFn: createFakeQueryFn([successResult()]),
      });
      await provider.checkPrerequisites();
      await provider.initialize({});
      assert.equal(provider.isLocalMode(), false);
      assert.deepEqual((await provider.executeCheck('Check', '.')).parsed?.issues, []);
    });
  });

  it('requires both custom bearer authentication variables to skip the login probe', async () => {
    for (const env of [{ ANTHROPIC_BASE_URL: 'http://localhost:3000' }, { ANTHROPIC_AUTH_TOKEN: 'test-token' }]) {
      await withAuthEnv(env, async () => {
        const provider = new ClaudeCodeProvider({ _detectLocalLogin: async () => false });
        await assert.rejects(provider.checkPrerequisites(), /No Claude credentials/);
        await assert.rejects(provider.initialize({}), /ANTHROPIC_AUTH_TOKEN/);
      });
    }
  });

  it('checkPrerequisites passes when ANTHROPIC_API_KEY is set, without probing local login', async () => {
    await withAuthEnv({ ANTHROPIC_API_KEY: 'test-key', AGHAST_LOCAL_CLAUDE: undefined }, async () => {
      let probed = false;
      const provider = new ClaudeCodeProvider({
        _detectLocalLogin: async () => {
          probed = true;
          return false;
        },
      });
      await provider.checkPrerequisites();
      assert.equal(probed, false, 'should not probe local login when an API key is present');
    });
  });

  it('checkPrerequisites passes when AGHAST_LOCAL_CLAUDE=true, without probing local login', async () => {
    await withAuthEnv({ ANTHROPIC_API_KEY: undefined, AGHAST_LOCAL_CLAUDE: 'true' }, async () => {
      let probed = false;
      const provider = new ClaudeCodeProvider({
        _detectLocalLogin: async () => {
          probed = true;
          return false;
        },
      });
      await provider.checkPrerequisites();
      assert.equal(probed, false, 'forced local mode should not probe');
    });
  });

  it('checkPrerequisites passes when local login is detected (no key, not forced)', async () => {
    await withAuthEnv({ ANTHROPIC_API_KEY: undefined, AGHAST_LOCAL_CLAUDE: undefined }, async () => {
      const provider = new ClaudeCodeProvider({ _detectLocalLogin: async () => true });
      await provider.checkPrerequisites();
    });
  });

  it('checkPrerequisites throws when no key, not forced, and not logged in', async () => {
    await withAuthEnv({ ANTHROPIC_API_KEY: undefined, AGHAST_LOCAL_CLAUDE: undefined }, async () => {
      const provider = new ClaudeCodeProvider({ _detectLocalLogin: async () => false });
      await assert.rejects(
        () => provider.checkPrerequisites(),
        /No Claude credentials|ANTHROPIC_API_KEY/,
      );
    });
  });

  it('initialize enters local mode (coveredBySubscription) when local login is detected', async () => {
    await withAuthEnv({ ANTHROPIC_API_KEY: undefined, AGHAST_LOCAL_CLAUDE: undefined }, async () => {
      const messages = [
        assistantMsg('Analyzing...'),
        {
          type: 'result',
          subtype: 'success',
          result: '{"issues":[]}',
          structured_output: { issues: [] },
          total_cost_usd: 0.0500,
          modelUsage: {
            'claude-sonnet-4-20250514': { inputTokens: 1000, outputTokens: 200 },
          },
        },
      ];
      const provider = new ClaudeCodeProvider({
        _queryFn: createFakeQueryFn(messages),
        _detectLocalLogin: async () => true,
      });
      await provider.initialize({});

      const result = await provider.executeCheck('test prompt', '/tmp/repo');
      assert.ok(result.tokenUsage?.reportedCost, 'Should have reportedCost');
      assert.equal(result.tokenUsage!.reportedCost!.coveredBySubscription, true);
    });
  });
});
