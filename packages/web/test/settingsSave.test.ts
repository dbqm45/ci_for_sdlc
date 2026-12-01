// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, setAccountsMode } from '../src/api';
import { isSettingsConflict } from '../src/lib/settingsSave';

// Saving settings with If-Match (docs/BACKLOG-DEFERRED.md: the 412 flow had no test). The server answers 412 when
// someone else saved after these settings were read; Settings then reloads instead of overwriting their save.

const reply = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

afterEach(() => {
  vi.unstubAllGlobals();
  setAccountsMode(false);
});

describe('saving settings', () => {
  it('SET-412-01: sends the ETag it read as If-Match and returns the new one', async () => {
    setAccountsMode(true);
    const fetchMock = vi.fn(async () => reply(200, { settings: { policy: {} } }, { etag: '"v2"' }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await api.saveSettings({}, '"v1"');
    expect(r.etag).toBe('"v2"');
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('PUT');
    expect((init.headers as Record<string, string>)['if-match']).toBe('"v1"');
  });

  it('SET-412-02: a save after someone else saved is a conflict, and so is one without an ETag (428)', async () => {
    setAccountsMode(true);
    vi.stubGlobal('fetch', vi.fn(async () => reply(412, { title: 'Precondition Failed', status: 412, detail: 'Settings changed since they were read.' })));
    const err = await api.saveSettings({}, '"stale"').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(412);
    expect(isSettingsConflict(err)).toBe(true);
    expect(isSettingsConflict(new ApiError(428, { status: 428 }))).toBe(true);
  });

  it('SET-412-03: other failures are shown as they are, not reloaded', () => {
    expect(isSettingsConflict(new ApiError(400, { status: 400 }))).toBe(false);
    expect(isSettingsConflict(new ApiError(500, { status: 500 }))).toBe(false);
    expect(isSettingsConflict(new Error('network'))).toBe(false);
    expect(isSettingsConflict(undefined)).toBe(false);
  });
});
