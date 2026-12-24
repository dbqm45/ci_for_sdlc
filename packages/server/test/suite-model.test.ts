import { createHmac } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app.js';
import { DEFAULT_ATLASSIAN_SCOPES, type ConnectConfig } from '../src/connections.js';
import { GatewayFetchError, gatewayFetch, isPrivateAddress } from '../src/gateway-fetch.js';
import { DEFAULT_SETTINGS } from '../src/store.js';
import type { SuiteLoginConfig } from '../src/suite-login.js';
import { ClientToken, MODEL_CONNECTION_FAILURE_MS, MODEL_PATH, SuiteModel, parseConnection, suiteModelSettings, type SuiteModelSettings } from '../src/suite-model.js';

// AN14 step 3 (di-contract 0.40.0, decision DS5): DI Definition reads the organization's model connection from DI Identity,
// calls the organization's gateway itself, and answers the suite console's signed list, check and status requests. Every
// gateway and identity service here is a fake: nothing reaches a real model.

const schema = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/di-contract/0.40.0/model-connection.schema.json', import.meta.url)), 'utf8'));
const example = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/di-contract/0.40.0/model-connection.json', import.meta.url)), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(schema);
const conforms = (def: string, value: unknown) => {
  const v = ajv.getSchema(`${schema.$id}#/$defs/${def}`)!;
  const ok = v(value);
  return ok ? true : v.errors;
};

const SECRET = 'dummy-suite-model-secret-0123456789abcdef';
const ISSUER = 'http://localhost:8180/realms/suite';
const suite: SuiteLoginConfig = { issuer: ISSUER, clientId: 'di-definition', clientSecret: 'dummy-suite-secret', organization: 'acme' };
const OLA = { name: 'Ola Nowak', id: '4f1c2a7e-0b1d-4c8e-9a51-2d3e4f5a6b7c' };

// ------------------------------------------------------------------ a fake gateway on 127.0.0.1
interface Seen {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}
let gateway: Server;
let base: string;
let seen: Seen[] = [];
let answer: (s: Seen) => { status?: number; headers?: Record<string, string>; body?: string | Buffer; hang?: boolean } = () => ({ status: 404 });
beforeAll(async () => {
  gateway = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const s = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(s);
      const a = answer(s);
      if (a.hang) return;
      res.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...a.headers });
      res.end(a.body ?? '');
    });
  });
  await new Promise<void>((r) => gateway.listen(0, '127.0.0.1', r));
  const addr = gateway.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  gateway.closeAllConnections();
  await new Promise((r) => gateway.close(r));
});

const json = (v: unknown) => JSON.stringify(v);
const anthropicList = { data: [{ type: 'model', id: 'delivery-default' }, { type: 'model', id: 'delivery-fast' }], has_more: false, first_id: 'delivery-default', last_id: 'delivery-fast' };
const openaiList = { object: 'list', data: [{ id: 'gpt-team', object: 'model' }, { id: 'gpt-team-mini', object: 'model' }] };
const anthropicMessage = (text: string, model = 'delivery-default') => ({ id: 'msg_1', type: 'message', role: 'assistant', model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } });
const openaiMessage = (content: string, model = 'gpt-team') => ({ id: 'c1', object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
/** A gateway that lists, checks and answers a refinement question in the given protocol. */
const workingGateway =
  (protocol: 'anthropic' | 'openai', answeredBy?: string) =>
  (s: Seen) => {
    if (s.method === 'GET' && s.url === '/v1/models') return { body: json(protocol === 'anthropic' ? anthropicList : openaiList) };
    const body = JSON.parse(s.body || '{}') as { model?: string; messages?: { content: string }[] };
    const isCheck = body.messages?.[0]?.content.startsWith('This is a connection check');
    const text = isCheck ? json({ ok: true, word: 'suite' }) : json({ question: 'Which currencies must the refund support?', unchanged: false });
    if (protocol === 'anthropic' && s.method === 'POST' && s.url.startsWith('/v1/messages')) return { body: json(anthropicMessage(text, answeredBy ?? body.model)) };
    if (protocol === 'openai' && s.method === 'POST' && s.url === '/v1/chat/completions') return { body: json(openaiMessage(text, answeredBy ?? body.model)) };
    return { status: 404 };
  };

// ------------------------------------------------------------------ a fake identity service (fetch)
let connection: Record<string, unknown> | null;
let identityDown = false;
let tokenRequests: string[] = [];
/** `<client> <scope>` of each token request (`-` without one). */
let tokenScopes: string[] = [];
/** The other organizations' connections, by alias. */
let others: Record<string, Record<string, unknown> | null> = {};
let connectionReads = 0;
const connectionOf = (patch: Record<string, unknown> = {}) => ({
  organization: 'acme',
  base_url: base,
  auth: 'suite_token',
  protocol: 'anthropic',
  default_model: 'delivery-default',
  fast_model: 'delivery-fast',
  listing: { at: '2026-12-18T09:12:00Z', outcome: 'listed', protocol: 'anthropic', models: ['delivery-default', 'delivery-fast'], via: 'di-definition' },
  updated_at: '2026-12-18T09:13:00Z',
  updated_by: OLA,
  ...patch,
});
const identity: typeof fetch = async (input, init) => {
  if (identityDown) throw new TypeError('fetch failed');
  const url = String(input);
  const reply = (status: number, v?: unknown) => new Response(v === undefined ? '' : json(v), { status, headers: { 'content-type': 'application/json' } });
  if (url === `${ISSUER}/.well-known/openid-configuration`) return reply(200, { issuer: ISSUER, token_endpoint: `${ISSUER}/protocol/openid-connect/token` });
  if (url === `${ISSUER}/protocol/openid-connect/token`) {
    const form = new URLSearchParams(String(init?.body));
    const client = form.get('client_id') ?? '';
    const scope = form.get('scope');
    tokenRequests.push(client);
    tokenScopes.push(`${client} ${scope ?? '-'}`);
    const known = { 'di-definition': 'dummy-suite-secret', 'di-definition-model': 'dummy-model-client-secret' } as Record<string, string>;
    if (form.get('grant_type') !== 'client_credentials' || known[client] !== form.get('client_secret')) return reply(401, { error: 'invalid_client' });
    if (scope === null) return reply(200, { access_token: `dummy-token-of-${client}`, expires_in: 300 });
    // DI Identity has a model-gateway-<alias> scope for acme and globex only (initech has no model gateway client scope).
    const alias = /^model-gateway-([a-z0-9-]+)$/.exec(scope)?.[1];
    if (!alias || !['acme', 'globex'].includes(alias)) return reply(400, { error: 'invalid_scope', error_description: 'Invalid scopes: ' + scope });
    return reply(200, { access_token: `dummy-token-of-${client}-for-${alias}`, expires_in: 300 });
  }
  const read = new RegExp(`^http://localhost:8180${MODEL_PATH}\\?organization=([a-z0-9-]+)$`).exec(url);
  if (read) {
    connectionReads++;
    // Only DI Definition's own service token reads the connection; the model client has no role for it.
    if ((init?.headers as Record<string, string>).authorization !== 'Bearer dummy-token-of-di-definition') return reply(403);
    const value = read[1] === 'acme' ? connection : others[read[1]!];
    return value ? reply(200, value) : reply(404);
  }
  return reply(599);
};

const settingsOf = (patch: Partial<SuiteModelSettings> = {}): SuiteModelSettings => ({ secret: SECRET, modelClientId: 'di-definition-model', modelClientSecret: 'dummy-model-client-secret', allowPrivate: true, ...patch });
const modelOf = (patch: Partial<SuiteModelSettings> = {}, now?: () => number) => new SuiteModel(suite, settingsOf(patch), { fetch: identity, ...(now && { now }) });
const rephrase = { itemKey: 'PAY-1', itemTitle: 'Refunds', text: 'what about currencies' };

beforeEach(() => {
  seen = [];
  tokenRequests = [];
  tokenScopes = [];
  others = {};
  connectionReads = 0;
  identityDown = false;
  connection = connectionOf();
  answer = workingGateway('anthropic');
});
afterEach(() => vi.unstubAllEnvs());

describe('gatewayFetch: the only way to the organization gateway', () => {
  const quick = (opts: Partial<Parameters<typeof gatewayFetch>[0]> = {}) => gatewayFetch({ allowPrivate: false, timeoutMs: 2000, maxBytes: 64 * 1024, ...opts });
  const reason = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e instanceof GatewayFetchError ? e.reason : `not a GatewayFetchError: ${String(e)}`;
    }
    return 'no error';
  };

  it('GF-01: https only; http only to a loopback name when private networks are allowed; no credentials in the address', async () => {
    expect(await reason(quick()('http://llm.acme.example.com/v1/models'))).toBe('not_https');
    expect(await reason(quick()(`${base}/v1/models`))).toBe('not_https');
    expect(await reason(quick({ allowPrivate: true })('http://llm.acme.example.com/v1/models'))).toBe('not_https');
    expect(await reason(quick({ resolve: async () => [{ address: '93.184.216.34', family: 4 }] })('https://user:pass@llm.acme.example.com/v1/models'))).toBe('other');
    answer = () => ({ body: json(openaiList) });
    const res = await quick({ allowPrivate: true })(`${base}/v1/models`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(openaiList);
  });

  it('GF-02: every address a name resolves to must be public, IPv4-mapped ones too, unless private networks are allowed', async () => {
    for (const address of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.20.0.5', '192.168.1.10', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:7f00:1', 'not-an-ip'])
      expect(isPrivateAddress(address), address).toBe(true);
    for (const address of ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946', '::ffff:93.184.216.34']) expect(isPrivateAddress(address), address).toBe(false);
    const resolve = vi.fn(async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ]);
    expect(await reason(quick({ resolve })('https://llm.acme.example.com/v1/models'))).toBe('private_address');
    expect(await reason(quick()('https://[::ffff:a00:1]/v1/models'))).toBe('private_address');
    expect(await reason(quick({ resolve: async () => [] })('https://llm.acme.example.com/v1/models'))).toBe('unreachable');
    expect(await reason(quick({ resolve: async () => Promise.reject(new Error('ENOTFOUND')) })('https://llm.acme.example.com/v1/models'))).toBe('unreachable');
  });

  it('GF-03: the connection goes to the checked address, resolved once', async () => {
    answer = () => ({ body: json(openaiList) });
    const resolve = vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]);
    const port = new URL(base).port;
    const res = await quick({ allowPrivate: true, resolve })(`http://localhost:${port}/v1/models`);
    expect(res.status).toBe(200);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(seen[0]!.headers.host).toBe(`localhost:${port}`);
  });

  it('GF-04: a redirect is an answer, never followed; the size limit holds, compressed answers included', async () => {
    answer = () => ({ status: 302, headers: { location: 'http://127.0.0.1:1/elsewhere' } });
    const res = await quick({ allowPrivate: true })(`${base}/v1/models`);
    expect(res.status).toBe(302);
    expect(seen).toHaveLength(1);
    answer = () => ({ body: 'x'.repeat(5000) });
    expect(await reason(quick({ allowPrivate: true, maxBytes: 1000 })(`${base}/v1/models`))).toBe('other');
    answer = () => ({ headers: { 'content-encoding': 'gzip' }, body: gzipSync(Buffer.from('y'.repeat(50_000))) });
    expect(await reason(quick({ allowPrivate: true, maxBytes: 10_000 })(`${base}/v1/models`))).toBe('other');
    answer = () => ({ headers: { 'content-encoding': 'gzip' }, body: gzipSync(Buffer.from(json(openaiList))) });
    expect(await (await quick({ allowPrivate: true })(`${base}/v1/models`)).json()).toEqual(openaiList);
    expect(seen.at(-1)!.headers['accept-encoding']).toBe('identity');
  });

  it('GF-05: no answer in time is a timeout', async () => {
    answer = () => ({ hang: true });
    expect(await reason(quick({ allowPrivate: true, timeoutMs: 150 })(`${base}/v1/models`))).toBe('timeout');
  });
});

describe('SuiteModel: the organization model', () => {
  it('SM-01: no connection set (404) leaves the installation settings; its status says where the AI comes from', async () => {
    connection = null;
    const m = modelOf();
    expect(await m.choice()).toEqual({ source: 'env' });
    const none = await m.status(undefined);
    expect(none).toEqual({ app: 'di-definition', source: 'none', ai: 'off', key: 'not_needed' });
    expect(conforms('status', none)).toBe(true);
    const own = await m.status({ model: 'claude-opus-5-5' });
    expect(own).toEqual({ app: 'di-definition', source: 'env', ai: 'on', key: 'not_needed', model: 'claude-opus-5-5' });
    expect(conforms('status', own)).toBe(true);
    expect(await m.list()).toEqual({ unavailable: 409, message: 'The organization has no model connection.' });
    expect(seen).toHaveLength(0);
  });

  it("SM-02: suite_token: the gateway gets only the model client's token, never DI Definition's own or a provider key", async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'dummy-anthropic-key-must-not-leave');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'dummy-anthropic-token-must-not-leave');
    const m = modelOf();
    const choice = await m.choice('medium');
    expect(choice).toMatchObject({ source: 'suite', model: 'delivery-default', updatedAt: '2026-12-18T09:13:00Z' });
    const analyzer = 'analyzer' in choice ? choice.analyzer : undefined;
    const out = await analyzer!.rephrase!(rephrase);
    expect(out.question).toBe('Which currencies must the refund support?');
    const call = seen.at(-1)!;
    expect(call.url).toMatch(/^\/v1\/messages/);
    expect(call.headers.authorization).toBe('Bearer dummy-token-of-di-definition-model-for-acme');
    expect(call.headers['x-api-key']).toBeUndefined();
    expect(JSON.stringify(call.headers)).not.toMatch(/must-not-leave|dummy-token-of-di-definition"/);
    // The short call goes to the fast model; no Claude API fallback through a gateway.
    const body = JSON.parse(call.body);
    expect(body.model).toBe('delivery-fast');
    expect(body.fallbacks).toBeUndefined();
    expect(tokenRequests.sort()).toEqual(['di-definition', 'di-definition-model']);
    // The model client's token is asked for the organization's own gateway: audience di-model-gateway:acme.
    expect(tokenScopes.sort()).toEqual(['di-definition -', 'di-definition-model model-gateway-acme']);
  });

  it('SM-03: app_key with an OpenAI-shaped gateway: list, check and an analysis call, each in the contract', async () => {
    connection = connectionOf({ auth: 'app_key', protocol: 'openai', default_model: 'gpt-team', fast_model: null, listing: { at: '2026-12-18T09:12:00Z', outcome: 'listed', protocol: 'openai', models: ['gpt-team', 'gpt-team-mini'] } });
    answer = workingGateway('openai', 'gpt-team-2026-12');
    const m = modelOf({ gatewayKey: 'dummy-gateway-key', modelClientSecret: undefined });
    const listing = await m.list();
    expect(listing).toMatchObject({ outcome: 'listed', protocol: 'openai', models: ['gpt-team', 'gpt-team-mini'], via: 'di-definition' });
    expect(conforms('listing', listing)).toBe(true);
    expect(seen[0]!.headers.authorization).toBe('Bearer dummy-gateway-key');
    const check = await m.check('gpt-team', OLA);
    expect(check).toMatchObject({ model: 'gpt-team', outcome: 'passed', answered_by: 'gpt-team-2026-12', via: 'di-definition', by: OLA });
    expect(conforms('check', check)).toBe(true);
    const choice = await m.choice();
    const analyzer = 'analyzer' in choice ? choice.analyzer : undefined;
    await analyzer!.rephrase!(rephrase);
    expect(seen.at(-1)!.url).toBe('/v1/chat/completions');
    expect(seen.at(-1)!.headers.authorization).toBe('Bearer dummy-gateway-key');
    expect(JSON.parse(seen.at(-1)!.body).model).toBe('gpt-team');
    const status = await m.status(undefined);
    expect(status).toEqual({ app: 'di-definition', source: 'suite', ai: 'on', key: 'present', model: 'gpt-team', updated_at: '2026-12-18T09:13:00Z' });
    expect(conforms('status', status)).toBe(true);
    // No model client token was asked for: the key is enough.
    expect(tokenRequests).toEqual(['di-definition']);
  });

  it('SM-04: the gateway failing is a fixed reason, never its text', async () => {
    const m = modelOf();
    answer = () => ({ status: 401, body: 'secret detail' });
    expect(await m.list()).toMatchObject({ outcome: 'failed', reason: 'unauthorized', models: [], protocol: null });
    answer = () => ({ body: json({ whatever: true }) });
    expect(await m.list()).toMatchObject({ outcome: 'failed', reason: 'unknown_protocol' });
    answer = () => ({ status: 400 });
    const noSchema = await m.check('delivery-default', OLA);
    expect(noSchema).toMatchObject({ outcome: 'failed', reason: 'no_structured_output' });
    expect(conforms('check', noSchema)).toBe(true);
    answer = () => ({ body: json({ ...anthropicMessage(''), stop_reason: 'refusal' }) });
    expect(await m.check('delivery-default', OLA)).toMatchObject({ outcome: 'failed', reason: 'refused' });
    answer = () => ({ body: json(anthropicMessage('not json')) });
    expect(await m.check('delivery-default', OLA)).toMatchObject({ outcome: 'failed', reason: 'no_structured_output' });
    connection = connectionOf({ base_url: 'http://localhost:9' });
    const down = await m.check('delivery-default', OLA);
    expect(down).toMatchObject({ outcome: 'failed', reason: 'unreachable' });
    expect(JSON.stringify(down)).not.toMatch(/secret detail|ECONNREFUSED/);
    const privateOne = modelOf({ allowPrivate: false });
    connection = connectionOf();
    expect(await privateOne.list()).toMatchObject({ outcome: 'failed', reason: 'not_https' });
  });

  it("SM-05: AI is off with a reason when DI Definition lacks the credential or the model left the gateway's list", async () => {
    const noClient = modelOf({ modelClientSecret: undefined });
    const off = await noClient.choice();
    expect(off).toMatchObject({ source: 'suite', off: 'no_key' });
    expect('note' in off && off.note).toMatch(/CI_SUITE_MODEL_CLIENT_SECRET/);
    const status = await noClient.status(undefined);
    expect(status).toMatchObject({ source: 'suite', ai: 'off', reason: 'no_key', key: 'not_needed' });
    expect(conforms('status', status)).toBe(true);
    connection = connectionOf({ auth: 'app_key' });
    expect(await modelOf().status(undefined)).toMatchObject({ ai: 'off', reason: 'no_key', key: 'missing' });
    connection = connectionOf({ default_model: 'delivery-old' });
    expect(await modelOf().choice()).toMatchObject({ source: 'suite', off: 'model_not_listed' });
    // Without a chosen model or a detected protocol the organization has not finished: the installation's settings stay.
    connection = connectionOf({ default_model: null });
    expect(await modelOf().choice()).toEqual({ source: 'env' });
    expect(seen).toHaveLength(0);
  });

  it('SM-06: the connection is kept 5 minutes; a failed read keeps the last one; never read = no AI at all', async () => {
    let t = Date.parse('2026-12-18T10:00:00Z');
    const m = modelOf({}, () => t);
    identityDown = true;
    expect(await m.choice()).toMatchObject({ source: 'suite', off: 'unknown' });
    identityDown = false;
    t += MODEL_CONNECTION_FAILURE_MS + 1;
    expect(await m.choice()).toMatchObject({ source: 'suite', model: 'delivery-default' });
    expect(connectionReads).toBe(1);
    t += 60_000;
    await m.choice();
    expect(connectionReads).toBe(1);
    t += 5 * 60_000;
    identityDown = true;
    expect(await m.choice()).toMatchObject({ source: 'suite', model: 'delivery-default' });
    // The console's requests always read the connection again: the admin may have just changed it.
    identityDown = false;
    connection = connectionOf({ default_model: 'delivery-fast' });
    expect(await m.status(undefined)).toMatchObject({ model: 'delivery-fast' });
  });

  it('SM-07: the connection is checked before use; the settings stop a bad start', () => {
    expect(parseConnection(example, 'ck-global')).toMatchObject({ organization: 'ck-global', protocol: 'anthropic', default_model: 'delivery-default' });
    expect(() => parseConnection(example, 'acme')).toThrow(/another organization/);
    expect(() => parseConnection({ ...example, base_url: 'https://llm.ck-global.example.com/v1' }, 'ck-global')).toThrow(/base_url/);
    expect(() => parseConnection({ ...example, base_url: 'http://llm.ck-global.example.com' }, 'ck-global')).toThrow(/base_url/);
    expect(() => parseConnection({ ...example, auth: 'password' }, 'ck-global')).toThrow(/auth/);
    expect(suiteModelSettings({})).toEqual({ modelClientId: 'di-definition-model', allowPrivate: false });
    expect(suiteModelSettings({ CI_SUITE_MODEL_SECRET: SECRET, CI_AI_GATEWAY_KEY: ' k ', CI_SUITE_MODEL_CLIENT_SECRET: 's', CI_AI_GATEWAY_ALLOW_PRIVATE: '1' }, 'di-definition')).toEqual({
      secret: SECRET,
      gatewayKey: 'k',
      modelClientId: 'di-definition-model',
      modelClientSecret: 's',
      allowPrivate: true,
    });
    expect(() => suiteModelSettings({ CI_SUITE_MODEL_SECRET: 'short' })).toThrow(/at least 32/);
    expect(() => suiteModelSettings({ CI_SUITE_MODEL_SECRET: SECRET, CI_SUITE_CONNECTIONS_SECRET: SECRET })).toThrow(/differ/);
    expect(() => suiteModelSettings({ CI_AI_GATEWAY_ALLOW_PRIVATE: 'yes' })).toThrow(/1 or 0/);
    expect(() => suiteModelSettings({ CI_SUITE_MODEL_CLIENT_ID: 'Not An Id' })).toThrow(/client id/);
  });

  it("SM-08: each organization's gateway gets a model token asked for its own scope, kept for it alone", async () => {
    others.globex = connectionOf({ organization: 'globex' });
    const m = modelOf();
    const globex = m.forOrganization('globex');
    const analyzerOf = async (o: SuiteModel) => {
      const c = await o.choice();
      return ('analyzer' in c ? c.analyzer : undefined)!;
    };
    await (await analyzerOf(m)).rephrase!(rephrase);
    await (await analyzerOf(globex)).rephrase!(rephrase);
    await (await analyzerOf(m)).rephrase!(rephrase);
    expect(seen.map((s) => s.headers.authorization)).toEqual([
      'Bearer dummy-token-of-di-definition-model-for-acme',
      'Bearer dummy-token-of-di-definition-model-for-globex',
      'Bearer dummy-token-of-di-definition-model-for-acme',
    ]);
    // One token per organization (audience di-model-gateway:<alias>); DI Definition's own token stays without a scope.
    expect(tokenScopes.filter((s) => s.startsWith('di-definition-model ')).sort()).toEqual(['di-definition-model model-gateway-acme', 'di-definition-model model-gateway-globex']);
    expect(tokenScopes.filter((s) => s.startsWith('di-definition ')).every((s) => s === 'di-definition -')).toBe(true);
  });

  it("SM-09: the installation's gateway key never goes to another organization's gateway", async () => {
    connection = connectionOf({ auth: 'app_key' });
    others.globex = connectionOf({ organization: 'globex', auth: 'app_key' });
    const m = modelOf({ gatewayKey: 'dummy-gateway-key-stays-home', modelClientSecret: undefined });
    const globex = m.forOrganization('globex');
    expect(await globex.list()).toMatchObject({ outcome: 'failed', reason: 'no_key' });
    expect(await globex.check('delivery-default', OLA)).toMatchObject({ outcome: 'failed', reason: 'no_key' });
    expect(await globex.choice()).toMatchObject({ source: 'suite', off: 'no_key' });
    expect(await globex.status(undefined)).toMatchObject({ ai: 'off', reason: 'no_key', key: 'missing' });
    expect(seen).toHaveLength(0);
    expect(await m.list()).toMatchObject({ outcome: 'listed' });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers['x-api-key']).toBe('dummy-gateway-key-stays-home');
  });

  it('SM-10: an organization without a model-gateway scope (invalid_scope) gets no token and nothing goes to its gateway', async () => {
    others.initech = connectionOf({ organization: 'initech' });
    const m = modelOf();
    const initech = m.forOrganization('initech');
    expect(await initech.list()).toMatchObject({ outcome: 'failed', reason: 'other' });
    expect(await initech.check('delivery-default', OLA)).toMatchObject({ outcome: 'failed', reason: 'other' });
    const c = await initech.choice();
    const analyzer = 'analyzer' in c ? c.analyzer : undefined;
    if (analyzer) await analyzer.rephrase!(rephrase).catch(() => undefined);
    expect(seen).toHaveLength(0);
    expect(tokenScopes).toContain('di-definition-model model-gateway-initech');
    await expect(new ClientToken(ISSUER, 'di-definition-model', settingsOf().modelClientSecret!, identity, Date.now, 'model-gateway-initech').get()).rejects.toThrow(/invalid_scope.*model-gateway-initech/);
    // The home organization is not affected.
    expect(await m.list()).toMatchObject({ outcome: 'listed' });
    expect(seen.at(-1)!.headers.authorization).toBe('Bearer dummy-token-of-di-definition-model-for-acme');
  });
});

describe('the console routes (GET models, POST check, GET status)', () => {
  type App = Awaited<ReturnType<typeof buildApp>>;
  const tokenConnect: ConnectConfig = { mode: 'token', publicUrl: 'http://localhost:4317', atlassian: { clientId: '', clientSecret: '', scopes: DEFAULT_ATLASSIAN_SCOPES } };
  let dir: string;
  let running: App | undefined;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ci-suite-model-'));
    vi.stubEnv('CI_DISABLE_SCHEDULE', 'true');
  });
  afterEach(async () => {
    await running?.app.close();
    running = undefined;
    rmSync(dir, { recursive: true, force: true });
  });
  const start = (opts: Partial<AppOptions> = {}) =>
    buildApp({ dataDir: dir, adminToken: 'dummy-admin-token', readToken: 'dummy-read-token', allowedHosts: ['ci.example.com'], allowedOrigins: [], connect: tokenConnect, suite, aiPlatform: false, suiteModel: modelOf(), ...opts });
  const sign = (method: string, url: string, body = '', opts: { secret?: string; ts?: number } = {}) => {
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    return { 'x-di-timestamp': ts, 'x-di-signature': `v1=${createHmac('sha256', opts.secret ?? SECRET).update(`${ts}.${method}.${url}.${body}`).digest('hex')}` };
  };
  const call = (app: App, method: 'GET' | 'POST', url: string, body = '', headers: Record<string, string> = sign(method, url, body)) =>
    app.app.inject({ method, url, headers: { host: 'di-definition:4317', ...(method === 'POST' && { 'content-type': 'application/json' }), ...headers }, ...(method === 'POST' && { payload: body }) });
  const checkBody = json({ model: 'delivery-default', by: OLA });

  it('RT-01: without CI_SUITE_MODEL_SECRET (or without the suite) the routes do not exist, even with the read token', async () => {
    running = await start({ suiteModel: modelOf({ secret: undefined }) });
    for (const [method, route] of [
      ['GET', 'models'],
      ['POST', 'check'],
      ['GET', 'status'],
    ] as const) {
      const url = `${MODEL_PATH}/${route}?organization=acme`;
      const body = method === 'POST' ? checkBody : '';
      expect((await call(running, method, url, body, { ...sign(method, url, body), authorization: 'Bearer dummy-read-token' })).statusCode).toBe(404);
    }
    await running.app.close();
    running = await start({ suiteModel: false });
    const url = `${MODEL_PATH}/status?organization=acme`;
    expect((await call(running, 'GET', url)).statusCode).toBe(404);
  });

  it('RT-02: signed by the console over method, path with query and body; anything else is a 401 before any work', async () => {
    running = await start();
    const url = `${MODEL_PATH}/status?organization=acme`;
    expect((await call(running, 'GET', url, '', {})).statusCode).toBe(401);
    expect((await call(running, 'GET', url, '', sign('GET', url, '', { secret: 'another-secret-another-secret-0123456789' }))).statusCode).toBe(401);
    expect((await call(running, 'GET', url, '', sign('GET', url, '', { ts: Math.floor(Date.now() / 1000) - 600 }))).statusCode).toBe(401);
    expect((await call(running, 'GET', url, '', sign('POST', url))).statusCode).toBe(401);
    expect((await call(running, 'GET', url, '', sign('GET', `${MODEL_PATH}/status?organization=other`))).statusCode).toBe(401);
    const checkUrl = `${MODEL_PATH}/check?organization=acme`;
    expect((await call(running, 'POST', checkUrl, checkBody, sign('POST', checkUrl, json({ model: 'delivery-fast', by: OLA })))).statusCode).toBe(401);
    expect(connectionReads).toBe(0);
    expect(seen).toHaveLength(0);
    const ok = await call(running, 'GET', url);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['cache-control']).toBe('no-store');
    expect(conforms('status', ok.json())).toBe(true);
    expect(ok.json()).toMatchObject({ app: 'di-definition', source: 'suite', ai: 'on', model: 'delivery-default' });
  });

  it('RT-03: only the installation suite organization; the check body is exactly { model, by }', async () => {
    running = await start();
    const other = `${MODEL_PATH}/models?organization=globex`;
    expect((await call(running, 'GET', other)).statusCode).toBe(404);
    const bad = `${MODEL_PATH}/models?organization=Not_An_Alias`;
    expect((await call(running, 'GET', bad)).statusCode).toBe(400);
    const checkUrl = `${MODEL_PATH}/check?organization=acme`;
    for (const body of ['not json', json({ model: 'delivery-default' }), json({ model: 'bad model', by: OLA }), json({ model: 'delivery-default', by: OLA, prompt: 'x' }), json({ model: 'delivery-default', by: { name: 'Ola' } })])
      expect((await call(running, 'POST', checkUrl, body)).statusCode, body).toBe(400);
    expect(seen).toHaveLength(0);
    const listed = await call(running, 'GET', `${MODEL_PATH}/models?organization=acme`);
    expect(listed.statusCode).toBe(200);
    expect(conforms('listing', listed.json())).toBe(true);
    const checked = await call(running, 'POST', checkUrl, checkBody);
    expect(checked.statusCode).toBe(200);
    expect(checked.json()).toMatchObject({ model: 'delivery-default', outcome: 'passed', by: OLA, via: 'di-definition' });
    expect(conforms('check', checked.json())).toBe(true);
  });

  it('RT-04: identity unreachable is a 503; no connection set is a 409 for the list', async () => {
    running = await start();
    identityDown = true;
    const res = await call(running, 'GET', `${MODEL_PATH}/models?organization=acme`);
    expect(res.statusCode).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
    identityDown = false;
    connection = null;
    expect((await call(running, 'GET', `${MODEL_PATH}/models?organization=acme`)).statusCode).toBe(409);
  });

  it("RT-05: an analysis in the organization's workspaces uses its model, outside the platform's limit; 'never' sends nothing", async () => {
    running = await start();
    const settings = structuredClone(DEFAULT_SETTINGS);
    const viaSuite = await running.engine.aiAnalyzer(settings);
    expect(viaSuite).toMatchObject({ source: 'suite', prices: {} });
    expect(viaSuite.analyzer?.provider).toBe('gateway');
    settings.ai.runOn = 'never';
    expect(await running.engine.aiAnalyzer(settings)).toEqual({ prices: {}, source: 'own' });
    connection = connectionOf({ auth: 'app_key' });
    settings.ai.runOn = DEFAULT_SETTINGS.ai.runOn;
    await running.app.close();
    running = await start({ suiteModel: modelOf() });
    const off = await running.engine.aiAnalyzer(settings);
    expect(off.analyzer).toBeUndefined();
    expect(off.note).toMatch(/CI_AI_GATEWAY_KEY/);
  });
});
