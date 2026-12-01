import { describe, expect, it } from 'vitest';
import { ClaudeCliError, parseClaudeOutput } from './claude-cli.ts';

function failureOf(code: number | null, stdout: string, stderr = ''): ClaudeCliError {
  try {
    parseClaudeOutput(code, stdout, stderr);
  } catch (e) {
    if (e instanceof ClaudeCliError) return e;
    throw e;
  }
  throw new Error('예외가 나지 않았다');
}

describe('parseClaudeOutput', () => {
  it('returns the model text of a successful envelope', () => {
    const out = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '  {"tags":[]}\n' });
    expect(parseClaudeOutput(0, out, '')).toBe('{"tags":[]}');
  });

  it('classifies the weekly-limit envelope (exit 1) as quota so batches stop instead of retrying', () => {
    // 2026-11-29 서버에서 받은 봉투 모양(합성 응답, 비용 0).
    const out = JSON.stringify({
      type: 'result', subtype: 'success', is_error: true, duration_api_ms: 0, total_cost_usd: 0,
      result: "You've hit your weekly limit · resets 6am (UTC) · out of usage credits",
    });
    const e = failureOf(1, out);
    expect(e.failure).toBe('quota');
    expect(e.message).toContain('resets 6am');
  });

  it('classifies a non-zero exit with no output as a retryable burst limit', () => {
    expect(failureOf(1, '').failure).toBe('empty');
  });

  it('does not mistake model prose about limits for a quota error when the call succeeded', () => {
    const out = JSON.stringify({ subtype: 'success', is_error: false, result: '대출 한도를 넘는다: you hit your credit limit' });
    expect(parseClaudeOutput(0, out, '')).toContain('credit limit');
  });

  it('reports other error envelopes as plain errors', () => {
    const out = JSON.stringify({ subtype: 'error_max_turns', is_error: true, result: '' });
    expect(failureOf(0, out).failure).toBe('error');
  });
});
