import { describe, expect, it } from 'vitest';
import { startupNotes } from '../src/startup-notes.js';

// The token warnings at start must say what the server really does: open reads only in token mode.

const joined = (notes: string[]) => notes.join('\n');

describe('start-up notes', () => {
  it('SN-01: token mode beyond loopback without tokens warns about open reads and loopback-only changes', () => {
    const out = joined(startupNotes({ host: '0.0.0.0', accountsEnabled: false }));
    expect(out).toContain('No CI_READ_TOKEN');
    expect(out).toContain('No CI_ADMIN_TOKEN');
    expect(out).toContain('Listening beyond loopback');
  });

  it('SN-02: token mode on loopback without tokens notes loopback-only changes, no open-read warning', () => {
    const out = joined(startupNotes({ host: '127.0.0.1', accountsEnabled: false }));
    expect(out).toContain('No CI_ADMIN_TOKEN');
    expect(out).not.toContain('Listening beyond loopback');
    expect(out).not.toContain('No CI_READ_TOKEN');
  });

  it('SN-03: token mode with both tokens set prints nothing', () => {
    expect(startupNotes({ host: '0.0.0.0', accountsEnabled: false, adminToken: 'a', readToken: 'r' })).toEqual([]);
  });

  it('SN-04: accounts mode beyond loopback without tokens prints no token warnings (reads and changes need a session)', () => {
    expect(startupNotes({ host: '0.0.0.0', accountsEnabled: true })).toEqual([]);
  });
});
