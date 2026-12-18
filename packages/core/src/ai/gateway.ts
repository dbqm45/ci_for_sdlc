import Anthropic from '@anthropic-ai/sdk';
import { ClaudeAnalyzer, OpenAICompatibleAnalyzer, type AiEffort } from './providers.js';
import type { SemanticAnalyzer } from './types.js';

/**
 * An organization's model gateway or provider API (AN14, decision DS5, di-contract 0.40.0 `model-connection`): the
 * suite names its address, how to authenticate and the chosen models; the protocol comes from the answer to
 * `GET <base>/v1/models`. Pure helpers here (no request is made): the server sends the requests through its own safe
 * fetch and passes it in.
 */
export type GatewayProtocol = 'openai' | 'anthropic';
export type GatewayReason =
  | 'unreachable'
  | 'not_https'
  | 'private_address'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'unknown_protocol'
  | 'model_not_listed'
  | 'no_structured_output'
  | 'invalid_answer'
  | 'refused'
  | 'rate_limited'
  | 'timeout'
  | 'no_key'
  | 'other';

/** A model id as the contract has it: the gateway's `id`, no spaces. */
export const GATEWAY_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;
export const isGatewayModel = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 200 && GATEWAY_MODEL.test(v);
const MAX_MODELS = 500;
type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export function detectModels(value: unknown): { protocol: GatewayProtocol; models: string[] } | null {
  if (!isObject(value) || !Array.isArray(value.data)) return null;
  const entries = value.data as unknown[];
  const ids = () => [...new Set(entries.flatMap((e) => (isObject(e) && isGatewayModel(e.id) ? [e.id] : [])))].slice(0, MAX_MODELS);
  if (typeof value.has_more === 'boolean' && entries.every((e) => isObject(e) && e.type === 'model')) return { protocol: 'anthropic', models: ids() };
  if (value.object === 'list') return { protocol: 'openai', models: ids() };
  return null;
}

/**
 * "Sprawdź model": one short request whose answer must follow a JSON schema. The text is fixed and holds nothing of the
 * organization; the answer is checked and dropped, never stored.
 */
export const CHECK_PROMPT = 'This is a connection check from DI Suite. Answer with ok set to true and word set to "suite".';
export const CHECK_SCHEMA = {
  type: 'object',
  properties: { ok: { type: 'boolean' }, word: { type: 'string' } },
  required: ['ok', 'word'],
  additionalProperties: false,
} as const;

/** The body of the check request for each protocol. */
export function checkRequest(protocol: GatewayProtocol, model: string): { path: string; body: Json } {
  const messages = [{ role: 'user', content: CHECK_PROMPT }];
  if (protocol === 'anthropic') {
    return { path: '/v1/messages', body: { model, max_tokens: 1024, messages, output_config: { format: { type: 'json_schema', schema: CHECK_SCHEMA } } } };
  }
  return {
    path: '/v1/chat/completions',
    body: { model, messages, response_format: { type: 'json_schema', json_schema: { name: 'suite_check', strict: true, schema: CHECK_SCHEMA } } },
  };
}

/** Judges the model's answer: passed, or the fixed reason; the model that answered when the gateway names another. */
export function judgeAnswer(protocol: GatewayProtocol, model: string, value: unknown): { outcome: 'passed' | 'failed'; reason?: GatewayReason; answered_by?: string } {
  if (!isObject(value)) return { outcome: 'failed', reason: 'invalid_answer' };
  const named = isGatewayModel(value.model) && value.model !== model ? { answered_by: value.model } : {};
  let text = '';
  if (protocol === 'anthropic') {
    if (value.stop_reason === 'refusal') return { outcome: 'failed', reason: 'refused', ...named };
    if (value.stop_reason === 'max_tokens') return { outcome: 'failed', reason: 'invalid_answer', ...named };
    const content = Array.isArray(value.content) ? value.content : [];
    text = content.flatMap((b) => (isObject(b) && b.type === 'text' && typeof b.text === 'string' ? [b.text] : [])).join('');
  } else {
    const choice = Array.isArray(value.choices) && isObject(value.choices[0]) ? value.choices[0] : {};
    const message = isObject(choice.message) ? choice.message : {};
    if (choice.finish_reason === 'content_filter' || (typeof message.refusal === 'string' && message.refusal)) return { outcome: 'failed', reason: 'refused', ...named };
    text = typeof message.content === 'string' ? message.content : '';
  }
  let answer: unknown;
  try {
    answer = JSON.parse(text.trim());
  } catch {
    return { outcome: 'failed', reason: 'no_structured_output', ...named };
  }
  const ok = isObject(answer) && answer.ok === true && typeof answer.word === 'string' && answer.word.trim().toLowerCase() === 'suite';
  return ok ? { outcome: 'passed', ...named } : { outcome: 'failed', reason: 'invalid_answer', ...named };
}

/** The fixed reason for an HTTP status of the gateway (never its text). */
export function reasonOfStatus(status: number, forCheck: boolean): GatewayReason {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return forCheck ? 'model_not_listed' : 'not_found';
  if (status === 429) return 'rate_limited';
  // A gateway or model that does not take the schema of the answer most often says so with a 400.
  if (forCheck && (status === 400 || status === 422)) return 'no_structured_output';
  return 'other';
}


/** What a gateway analyzer needs: the address (without `/v1`), the protocol, the models and how to send. */
export interface GatewayAnalyzerConfig {
  baseUrl: string;
  protocol: GatewayProtocol;
  model: string;
  /** For short calls; default `model`. */
  fastModel?: string;
  effort?: AiEffort;
  /** For each call: the suite token of the model client, or the application's key for the gateway. */
  credential: () => Promise<{ kind: 'key' | 'token'; value: string }>;
  /** The server's safe fetch (address checked after DNS, pinned, no redirects, limits). */
  fetch: typeof fetch;
}

/**
 * The reviewer through an organization's gateway. Anthropic protocol: the Claude SDK with the gateway as base URL and
 * only the credential given here (both `apiKey` and `authToken` passed, so neither ANTHROPIC_API_KEY nor
 * ANTHROPIC_AUTH_TOKEN of the server is read and sent to the gateway), no server-side fallback (a Claude API feature).
 * OpenAI protocol: `POST <base>/v1/chat/completions` with a JSON schema and the credential as a bearer.
 */
export function createGatewayAnalyzer(cfg: GatewayAnalyzerConfig): SemanticAnalyzer {
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const fast = cfg.fastModel && cfg.fastModel !== cfg.model ? cfg.fastModel : undefined;
  if (cfg.protocol === 'anthropic') {
    const client = async () => {
      const c = await cfg.credential();
      return new Anthropic({ baseURL: base, apiKey: c.kind === 'key' ? c.value : null, authToken: c.kind === 'token' ? c.value : null, fetch: cfg.fetch, maxRetries: 1, timeout: 10 * 60_000 });
    };
    return new ClaudeAnalyzer('gateway', { provider: 'anthropic', model: cfg.model, ...(cfg.effort && { effort: cfg.effort }) }, client, fast);
  }
  return new OpenAICompatibleAnalyzer('gateway', { provider: 'custom', model: cfg.model }, `${base}/v1/chat/completions`, async () => ({ Authorization: `Bearer ${(await cfg.credential()).value}` }), { ...(fast && { fastModel: fast }), fetch: cfg.fetch });
}
