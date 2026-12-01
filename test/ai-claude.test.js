'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRuntime } = require('./helpers/fake-gas');

function setup() {
  const rt = createRuntime();
  rt.__state.props.ADMIN_INITIAL_PASSWORD = 'Admin12345';
  rt.setup();
  const admin = rt.apiLogin('admin', 'Admin12345').data.token;
  return { rt, admin };
}

const reply = (obj, extra) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(Object.assign({
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(obj) }], stop_reason: 'end_turn', usage: { input_tokens: 11, output_tokens: 7 } }, extra || {})) });

test('Claude: config, request shape, response parsing', () => {
  const { rt, admin } = setup();
  const cfg = rt.apiSetAiConfig(admin, { provider: 'claude', model: 'gemini-2.5-flash', api_key: 'sk-ant-test-0000000000000000000000' }).data;
  assert.equal(cfg.provider, 'claude');
  assert.equal(cfg.model, 'claude-opus-5-5', 'switching provider with the old model resets to the Claude default');
  assert.equal(cfg.key_property, 'ANTHROPIC_API_KEY');
  assert.equal(cfg.connected, true);
  assert.equal(cfg.free_tier_notice, false);

  let sent;
  rt.__state.fetchHandler = (url, opt) => { sent = { url, opt, body: JSON.parse(opt.payload) }; return reply({ ok: true, model_note: 'x' }); };
  const r = rt.apiTestAi(admin);
  assert.equal(r.ok, true, JSON.stringify(r.error));
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.opt.headers['x-api-key'], 'sk-ant-test-0000000000000000000000');
  assert.equal(sent.opt.headers['anthropic-version'], '2026-10-21');
  assert.equal(sent.opt.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(sent.body.fallbacks, 'default');
  assert.equal(sent.body.model, 'claude-opus-5-5');
  assert.equal(sent.body.temperature, undefined, 'no sampling params');
  assert.equal(sent.body.output_config.effort, 'medium');
  const sch = sent.body.output_config.format;
  assert.equal(sch.type, 'json_schema');
  assert.equal(sch.schema.type, 'object');
  assert.equal(sch.schema.additionalProperties, false);
  assert.equal(sch.schema.properties.ok.type, 'boolean');
});

test('Claude: images and PDFs as content blocks; nullable → anyOf null', () => {
  const { rt } = setup();
  let body;
  rt.__state.fetchHandler = (url, opt) => { body = JSON.parse(opt.payload); return reply({ a: 1 }); };
  const out = rt.AiProviders.claude.generateJson({ model: 'claude-haiku-4-5' }, 'sk-ant-test-0000000000000000000000', 'sys',
    [{ text: 'hello' }, { mime: 'image/jpeg', data: 'AAA' }, { mime: 'application/pdf', data: 'BBB' }, { mime: 'audio/mp4', data: 'CCC' }],
    { type: 'OBJECT', properties: { n: { type: 'INTEGER', nullable: true }, list: { type: 'ARRAY', items: { type: 'OBJECT', properties: { s: { type: 'STRING', enum: ['A', 'B'] } }, required: ['s'] } } }, required: ['n'] });
  assert.equal(out.text, '{"a":1}');
  assert.equal(out.tokens_in, 11);
  const c = body.messages[0].content;
  assert.deepEqual(c[1], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAA' } });
  assert.deepEqual(c[2], { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'BBB' } });
  assert.equal(c[3].type, 'text', 'audio is not sent');
  assert.equal(body.output_config.effort, undefined, 'no effort on older models');
  assert.equal(body.fallbacks, undefined);
  const s = body.output_config.format.schema;
  assert.deepEqual(s.properties.n, { anyOf: [{ type: 'integer' }, { type: 'null' }] });
  assert.equal(s.properties.list.items.additionalProperties, false);
  assert.deepEqual(s.properties.list.items.properties.s.enum, ['A', 'B']);
});

test('Claude: errors and refusals are reported, keys redacted', () => {
  const { rt } = setup();
  const call = () => rt.AiProviders.claude.generateJson({ model: 'claude-opus-5-5' }, 'sk-ant-test-0000000000000000000000', 's', [{ text: 'x' }], { type: 'OBJECT', properties: {} });
  rt.__state.fetchHandler = () => ({ getResponseCode: () => 401, getContentText: () => '{}' });
  assert.throws(call, (e) => e.code === 'AI_AUTH');
  rt.__state.fetchHandler = () => ({ getResponseCode: () => 400, getContentText: () => 'bad key sk-ant-api03-abcdefghijklmnopqrstuvwxyz' });
  assert.throws(call, (e) => e.code === 'AI_HTTP' && !/abcdefghij/.test(e.message));
  rt.__state.fetchHandler = () => reply({}, { stop_reason: 'refusal', content: [], stop_details: { explanation: 'policy' } });
  assert.throws(call, (e) => e.code === 'AI_REFUSED');
  rt.__state.fetchHandler = () => reply({}, { stop_reason: 'max_tokens' });
  assert.throws(call, (e) => e.code === 'AI_EMPTY');
});
