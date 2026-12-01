import { spawn } from 'node:child_process';

/**
 * `claude -p` 한 번 호출에 쓰는 공통 인자.
 * 기본값으로 부르면 Claude Code 의 시스템 프롬프트·도구 정의·설정 파일이 매 호출에 실려 입력이 약 4.6만 토큰이 된다
 * (2026-11 실측, 한 단어 답에도 동일). 시스템 프롬프트를 바꾸고 도구·설정·MCP 를 끄면 약 600 토큰이다.
 * `--tools ""` 만 끄고 설정을 남기면 오히려 늘어난다(37만 토큰 실측) — 넷을 함께 쓴다.
 */
export const CLAUDE_PRINT_ARGS: readonly string[] = [
  '-p', '--output-format', 'json', '--max-turns', '1',
  '--system-prompt', '요청한 형식으로만 답한다.',
  '--tools', '',
  '--setting-sources', '',
  '--strict-mcp-config',
];

/**
 * quota: 구독 사용 한도 소진(주간·세션) — 재개 시각까지 어떤 호출도 성공하지 않으니 배치는 즉시 멈춘다.
 * empty: 비정상 종료 + 출력 없음 — 버스트 레이트리밋으로 보이며 잠시 뒤 재시도하면 풀린다.
 * error: 그 밖의 실패(타임아웃·오류 응답·JSON 아님).
 */
export type ClaudeFailure = 'quota' | 'empty' | 'error';

export class ClaudeCliError extends Error {
  constructor(message: string, readonly failure: ClaudeFailure) {
    super(message);
    this.name = 'ClaudeCliError';
  }
}

// 한도 소진 시 CLI는 exit 1 과 함께 is_error 봉투의 result 에 안내문을 싣는다
// (2026-11-29 실측: "You've hit your weekly limit · resets 6am (UTC) · out of usage credits").
const QUOTA_TEXT = /hit your [\w\s-]*limit|usage limit reached|out of (?:usage )?credits/i;

/** CLI 종료 코드·출력을 모델 최종 텍스트로 바꾸고, 실패면 원인별 ClaudeCliError 를 던진다. */
export function parseClaudeOutput(code: number | null, stdout: string, stderr: string): string {
  let envelope: { result?: unknown; is_error?: boolean; subtype?: string; api_error_status?: unknown } | null = null;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    envelope = null;
  }
  const text = typeof envelope?.result === 'string' ? envelope.result.trim() : '';
  const failed = code !== 0 || !envelope || envelope.is_error === true || envelope.api_error_status != null
    || (envelope.subtype != null && envelope.subtype !== 'success');
  if (!failed) return text;
  if (envelope?.api_error_status === 429 || QUOTA_TEXT.test(text)) {
    throw new ClaudeCliError(`Claude 사용 한도 도달: ${text.slice(0, 160) || 'HTTP 429'}`, 'quota');
  }
  if (!stdout.trim() && !stderr.trim()) {
    throw new ClaudeCliError(`claude CLI exit ${code}: 빈 응답(버스트 레이트리밋 추정)`, 'empty');
  }
  throw new ClaudeCliError(`claude CLI exit ${code}: ${(text || stderr || stdout).slice(0, 200)}`, 'error');
}

/** 구독 CLI 1회 호출 → 모델 최종 텍스트. */
export async function runClaudePrint(prompt: string, opts: { timeoutMs?: number; model?: string } = {}): Promise<string> {
  const args = opts.model ? [...CLAUDE_PRINT_ARGS, '--model', opts.model] : [...CLAUDE_PRINT_ARGS];
  const { code, stdout, stderr } = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const cp = spawn('claude', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => {
      cp.kill('SIGKILL');
      reject(new ClaudeCliError('claude CLI 타임아웃', 'error'));
    }, opts.timeoutMs ?? 120_000);
    cp.stdout.on('data', (d) => (out += d));
    cp.stderr.on('data', (d) => (err += d));
    cp.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    cp.on('close', (c) => {
      clearTimeout(timer);
      resolve({ code: c, stdout: out, stderr: err });
    });
    cp.stdin.write(prompt);
    cp.stdin.end();
  });
  return parseClaudeOutput(code, stdout, stderr);
}

/** claude CLI 설치 여부(--version, 토큰 소모 없음). */
export async function claudeCliAvailable(): Promise<boolean> {
  return new Promise((resolve) => {
    const cp = spawn('claude', ['--version'], { stdio: 'ignore' });
    cp.on('error', () => resolve(false));
    cp.on('close', (code) => resolve(code === 0));
  });
}
