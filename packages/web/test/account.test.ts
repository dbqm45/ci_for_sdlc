import { describe, expect, it } from 'vitest';
import { assignableRoles, canManage, disabledReason, loginErrorFrom, offersSuiteLogin, organizationHeader, orgLabel, roleLabel, showLogin, startWorkspace, switchableOrganizations, type Me } from '../src/lib/account';
import { authStep } from '../src/lib/auth';

// Accounts mode (docs/ACCOUNTS-PLAN.md, stage 2): the login screen, the person menu and buttons a role may not use.

const person = (role: 'owner' | 'admin' | 'member' | 'viewer'): Me => ({ mode: 'accounts', user: { id: 'u1', name: 'Mia Member', email: '', role } });
const TOKEN: Me = { mode: 'token', user: null };

describe('who is logged in', () => {
  it('ACC-01: the login screen shows only in accounts mode without a user', () => {
    expect(showLogin({ mode: 'accounts', user: null })).toBe(true);
    expect(showLogin(person('viewer'))).toBe(false);
    expect(showLogin(TOKEN)).toBe(false);
    expect(showLogin(undefined)).toBe(false);
  });

  it('ACC-02: the login error comes from the address', () => {
    expect(loginErrorFrom('?login_error=This%20invitation%20is%20no%20longer%20valid.')).toBe('This invitation is no longer valid.');
    expect(loginErrorFrom('?x=1')).toBe('');
    expect(loginErrorFrom('')).toBe('');
  });

  it('ACC-02b: the login screen offers the suite login only when the server has it (docs/SUITE-LOGIN-PLAN.md)', () => {
    expect(offersSuiteLogin({ mode: 'accounts', user: null, suiteLogin: true })).toBe(true);
    expect(offersSuiteLogin({ mode: 'accounts', user: null, suiteLogin: false })).toBe(false);
    expect(offersSuiteLogin({ mode: 'accounts', user: null })).toBe(false);
    expect(offersSuiteLogin(undefined)).toBe(false);
  });

  it('ACC-03: roles have readable names', () => {
    expect(roleLabel('owner')).toBe('Owner');
    expect(roleLabel('viewer')).toBe('Viewer');
  });
});

describe('buttons a role may not use', () => {
  it.each([
    ['token mode never disables', TOKEN, 'admin', undefined],
    ['before /me is known nothing is disabled', undefined, 'admin', undefined],
    ['a strong enough role', person('admin'), 'member', undefined],
    ['the same role', person('member'), 'member', undefined],
    ['a Viewer cannot analyse', person('viewer'), 'member', 'Needs the Member role'],
    ['a Member cannot change settings', person('member'), 'admin', 'Needs the Admin role'],
    ['an Admin cannot do what only the Owner does', person('admin'), 'owner', 'Needs the Owner role'],
  ] as const)('ACC-04: %s', (_, me, need, expected) => {
    expect(disabledReason(me, need)).toBe(expected);
  });
});

describe('managing members', () => {
  it('ACC-05: an Admin gives every role but Owner; the Owner gives all', () => {
    expect(assignableRoles('owner')).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect(assignableRoles('admin')).toEqual(['admin', 'member', 'viewer']);
    expect(assignableRoles('member')).toEqual([]);
  });

  it('ACC-06: an Admin cannot change or remove the Owner', () => {
    expect(canManage('owner', 'owner')).toBe(true);
    expect(canManage('admin', 'owner')).toBe(false);
    expect(canManage('admin', 'member')).toBe(true);
    expect(canManage('member', 'viewer')).toBe(false);
  });
});

describe('tokens in accounts mode', () => {
  it('ACC-07: a 401 never asks for a token; a person logs in instead', () => {
    expect(authStep({ status: 401, challenge: true, retried: false, used: '', current: '', accounts: true })).toBe('fail');
    expect(authStep({ status: 401, challenge: true, retried: false, used: '', current: '' })).toBe('prompt');
  });
});

describe('where the app opens (docs/ORGANIZATIONS-PLAN.md)', () => {
  const beta: Me = { mode: 'accounts', user: { id: 'u2', name: 'Bea Beta', email: '', role: 'owner' }, org: { id: 'o2', name: 'Beta' }, home: 'beta-team' };
  it.each([
    ['a person of another organization opens on their workspace', beta, undefined, 'default', 'beta-team'],
    ['an address that names a workspace wins', beta, 'beta-mobile', 'beta-mobile', undefined],
    ['already there', beta, undefined, 'beta-team', undefined],
    ['the first organization stays on default', { ...beta, home: 'default' }, undefined, 'default', undefined],
    ['token mode has no home', TOKEN, undefined, 'default', undefined],
    ['an organization without a workspace stays', { ...beta, home: null }, undefined, 'default', undefined],
  ] as const)('ACC-ORG: %s', (_, me, address, current, expected) => {
    expect(startWorkspace(me, address, current)).toBe(expected);
  });
});

// The organization switcher (docs/plan-wielodostepnosc.md, step 8).
describe('the organization switcher', () => {
  const acme = { id: 'o1', name: 'Acme', alias: 'acme', role: 'owner' as const };
  const beta = { id: 'o2', name: 'Beta Corp', alias: 'beta', role: 'viewer' as const };
  const withOrgs = (organizations: Me['organizations']): Me => ({ ...person('owner'), org: { id: 'o1', name: 'Acme' }, organizations });

  it('ORG-SW-01: shows only for a person in two or more organizations, in accounts mode', () => {
    expect(switchableOrganizations(withOrgs([acme, beta]))).toEqual([acme, beta]);
    expect(switchableOrganizations(withOrgs([acme]))).toEqual([]);
    expect(switchableOrganizations(withOrgs(undefined))).toEqual([]);
    expect(switchableOrganizations({ ...withOrgs([acme, beta]), user: null })).toEqual([]);
    expect(switchableOrganizations({ ...withOrgs([acme, beta]), mode: 'token' })).toEqual([]);
    expect(switchableOrganizations(undefined)).toEqual([]);
  });

  it('ORG-SW-02: changes carry the organization the page shows; reads and token mode do not', () => {
    expect(organizationHeader('POST', 'o1')).toEqual({ 'x-ci-organization': 'o1' });
    expect(organizationHeader('DELETE', 'o2')).toEqual({ 'x-ci-organization': 'o2' });
    expect(organizationHeader('GET', 'o1')).toEqual({});
    expect(organizationHeader('POST', undefined)).toEqual({});
  });

  it('ORG-SW-03: an organization reads as its name, with the alias when it differs', () => {
    expect(orgLabel(acme)).toBe('Acme (acme)');
    expect(orgLabel({ id: 'o3', name: 'gamma', alias: 'gamma', role: 'member' })).toBe('gamma');
    expect(orgLabel({ id: 'o4', name: 'Local', role: 'member' })).toBe('Local');
  });
});
