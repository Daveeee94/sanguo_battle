/**
 * 模型客户端（T-19，docs/03 §1）
 *
 * 两条硬规则写在这里，而不是靠调用方记得：
 *   1. 所有请求显式传 thinking: disabled —— 否则 reasoning_tokens 会吃光 max_tokens
 *   2. 首字超时即抛 LlmTimeoutError，由上层降级，不在这里重试
 */

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  messages: LlmMessage[];
  model: string;
  maxTokens: number;
  temperature: number;
  /** 首字超时（毫秒） */
  timeoutMs: number;
}

export interface LlmClient {
  stream(req: LlmRequest): AsyncIterable<string>;
}

export class LlmTimeoutError extends Error {
  constructor(message = '模型首字超时') {
    super(message);
    this.name = 'LlmTimeoutError';
  }
}

export class LlmUnavailableError extends Error {
  constructor(message = '模型服务不可用') {
    super(message);
    this.name = 'LlmUnavailableError';
  }
}

export interface DeepSeekGatewayConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
}

/** OpenAI 兼容的流式客户端（阿里云 MaaS 网关同样适用，见 ADR-028） */
export function createLlmClient(cfg: DeepSeekGatewayConfig): LlmClient {
  return {
    async *stream(req: LlmRequest): AsyncIterable<string> {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), req.timeoutMs);

      try {
        const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cfg.apiKey}`,
          },
          body: JSON.stringify({
            model: req.model,
            messages: req.messages,
            max_tokens: req.maxTokens,
            temperature: req.temperature,
            stream: true,
            // 见文件头规则 1
            thinking: { type: 'disabled' },
          }),
          signal: controller.signal,
        });

        if (!res.ok || !res.body) {
          throw new LlmUnavailableError(`模型返回 ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';

        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });

          const lines = buf.split('\n');
          buf = lines.pop() ?? '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') return;
            try {
              const json = JSON.parse(payload) as {
                choices?: { delta?: { content?: string } }[];
              };
              const piece = json.choices?.[0]?.delta?.content;
              if (piece) yield piece;
            } catch {
              // 非 JSON 行（心跳/空行）忽略
            }
          }
        }
      } catch (e) {
        if (e instanceof Error && e.name === 'AbortError') throw new LlmTimeoutError();
        throw e;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
