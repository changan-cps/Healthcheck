'use strict';
// CPS SSO: sign-in with a ticket from the CPS Digital Platform portal.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createRuntime } = require('./helpers/fake-gas');

const SECRET = 'test-secret-123';
function ticket(over, secret) {
  const payload = Object.assign({ t: 'k', u: 'Somchai', n: 'สมชาย ใจดี', app: 'cps-health-check', role: 'auditor', exp: Date.now() + 120000, jti: crypto.randomUUID() }, over);
  const part = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return part + '.' + crypto.createHmac('sha256', secret || SECRET).update(part).digest('base64url');
}
function boot(withSecret) {
  const rt = createRuntime();
  rt.__state.props.ADMIN_INITIAL_PASSWORD = 'Admin12345';
  rt.setup();
  if (withSecret !== false) rt.__state.props.SSO_SECRET = SECRET;
  return rt;
}

test('without SSO_SECRET nothing changes: password login works, tickets are refused', () => {
  const rt = boot(false);
  assert.equal(rt.apiSsoInfo().data.sso_only, false);
  assert.ok(rt.apiLogin('admin', 'Admin12345').ok);
  assert.equal(rt.apiSsoLogin(ticket()).error.code, 'SSO_OFF');
});

test('a valid ticket creates the user with the portal role and signs in', () => {
  const rt = boot();
  const r = rt.apiSsoLogin(ticket(), 'test-agent');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.data.user.username, 'somchai');
  assert.equal(r.data.user.display_name, 'สมชาย ใจดี');
  assert.equal(r.data.user.role, 'AUDITOR');
  assert.equal(r.data.user.must_change_password, false);
  const md = rt.apiMasterData(r.data.token);
  assert.ok(md.ok, JSON.stringify(md.error));
  assert.equal(md.data.user.username, 'somchai');
});

test('portal-only: the password form is closed once the secret is set, unless re-enabled', () => {
  const rt = boot();
  assert.equal(rt.apiSsoInfo().data.sso_only, true);
  assert.equal(rt.apiLogin('admin', 'Admin12345').error.code, 'SSO_ONLY');
  rt.__state.props.ALLOW_LOCAL_LOGIN = 'true';
  assert.ok(rt.apiLogin('admin', 'Admin12345').ok);
});

test('bad tickets are rejected', () => {
  const rt = boot();
  const bad = t => assert.equal(rt.apiSsoLogin(t).error.code, 'SSO_BAD');
  bad(ticket({}, 'other-secret'));
  bad(ticket({ app: 'cps-pjo-audit' }));
  bad(ticket({ exp: Date.now() - 1000 }));
  bad(ticket({ t: 's' }));
  bad('garbage'); bad('');
  const once = ticket();
  assert.ok(rt.apiSsoLogin(once).ok);
  bad(once);
});

test('the portal role wins on the next sign-in; an SSO-made account has no usable password', () => {
  const rt = boot();
  assert.equal(rt.apiSsoLogin(ticket({ role: 'viewer' })).data.user.role, 'VIEWER');
  const r = rt.apiSsoLogin(ticket({ role: 'admin', n: 'New Name' }));
  assert.equal(r.data.user.role, 'ADMIN');
  assert.equal(r.data.user.display_name, 'New Name');
  assert.equal(rt.apiSsoLogin(ticket({ role: 'nonsense' })).data.user.role, 'VIEWER');
  rt.__state.props.ALLOW_LOCAL_LOGIN = 'true';
  assert.equal(rt.apiLogin('somchai', '').ok, false);
  assert.equal(rt.apiLogin('somchai', 'sso:').ok, false);
});
