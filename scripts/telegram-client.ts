import { Agent, fetch as undiciFetch, setGlobalDispatcher } from 'undici';

const TELEGRAM_TIMEOUT_MS = 15_000;

setGlobalDispatcher(new Agent({
  connect: { family: 4, timeout: TELEGRAM_TIMEOUT_MS },
  headersTimeout: TELEGRAM_TIMEOUT_MS,
  bodyTimeout: TELEGRAM_TIMEOUT_MS,
}));

type FetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

type FetchResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type FetchImpl = (input: string, init?: FetchInit) => Promise<FetchResponse>;

const defaultFetch = undiciFetch as unknown as FetchImpl;

type TelegramResponse<T> = {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
};

export type TelegramUpdate = {
  update_id: number;
  message?: TelegramChatMessage;
  channel_post?: TelegramChatMessage;
  callback_query?: TelegramCallbackQuery;
};

export type TelegramCallbackQuery = { id: string; from: { id: number }; data?: string; message?: TelegramChatMessage };

/** 봇 API 로 받을 수 있는 파일은 20MB 까지(getFile 제한). */
export type TelegramDocument = { file_id: string; file_name?: string; mime_type?: string; file_size?: number };

export type TelegramChatMessage = { chat: { id: number }; text?: string; caption?: string; document?: TelegramDocument };

export type TelegramMessage = { message_id: number };

export class TelegramApiError extends Error {
  constructor(readonly errorCode: number, description: string) {
    super(`Telegram API ${errorCode}: ${description}`);
    this.name = 'TelegramApiError';
  }
}

export function createTelegramClient(token: string, fetchImpl: FetchImpl = defaultFetch): {
  getUpdates(offset: number): Promise<TelegramUpdate[]>;
  sendMessage(chatId: string | number, text: string, replyMarkup?: unknown): Promise<TelegramMessage>;
  sendPhoto(chatId: string | number, photo: string, caption?: string, replyMarkup?: unknown): Promise<TelegramMessage>;
  answerCallbackQuery(callbackQueryId: string, text: string): Promise<boolean>;
  downloadDocument(fileId: string): Promise<Buffer>;
} {
  const api = `https://api.telegram.org/bot${token}`;

  async function request<T>(method: string, body: Record<string, unknown>): Promise<T> {
    const response = await fetchImpl(`${api}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    const payload = await response.json() as TelegramResponse<T>;
    if (!response.ok || !payload.ok) {
      throw new TelegramApiError(payload.error_code ?? response.status, payload.description ?? `HTTP ${response.status}`);
    }
    return payload.result as T;
  }

  return {
    getUpdates: (offset) => request<TelegramUpdate[]>('getUpdates', { offset, timeout: 0 }),
    sendMessage: (chatId, text, replyMarkup) => request<TelegramMessage>('sendMessage', {
      chat_id: chatId,
      text: text.slice(0, 3900),
      disable_web_page_preview: true,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
    sendPhoto: (chatId, photo, caption, replyMarkup) => request<TelegramMessage>('sendPhoto', {
      chat_id: chatId,
      photo,
      ...(caption ? { caption: caption.slice(0, 1024) } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
    // 콜백은 반드시 answer해야 클라이언트 로딩 스피너가 멈춘다. 토스트는 200자 제한.
    answerCallbackQuery: (callbackQueryId, text) => request<boolean>('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      text: text.slice(0, 190),
    }),
    // getFile 로 서버 경로를 받은 뒤 파일 엔드포인트에서 바이트를 받는다.
    downloadDocument: async (fileId) => {
      const file = await request<{ file_path?: string }>('getFile', { file_id: fileId });
      if (!file.file_path) throw new TelegramApiError(400, 'file_path 없음(20MB 초과 파일은 봇 API로 받을 수 없음)');
      const response = await fetchImpl(`https://api.telegram.org/file/bot${token}/${file.file_path}`, {
        signal: AbortSignal.timeout(60_000),
      });
      if (!response.ok) throw new TelegramApiError(response.status, `파일 다운로드 HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    },
  };
}
