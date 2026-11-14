import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GENESIS_PREV_HASH, canonicalJson, sha256Hex, hashOf, seal, verifyChain, buildEntry, ulid,
} from '../src/ledger.js';

// Same two entries as VECTOR_ENTRIES in tools/ledger_vectors.py.
const VECTOR_ENTRIES = [
  { entry_id: '01JCX4M8Q2W7Z9K3R5T6Y8B1N0', agent: 'app', kind: 'app_start',
    status: 'green', rag: { summary: 'App started', keywords: ['startup'] } },
  { entry_id: '01JCX4M8Q2W7Z9K3R5T6Y8B1N1', agent: 'app', kind: 'stream_event',
    status: 'grey', payload: { channel: 'CBC News "Live"', bitrate_kbps: 4500, ok: true },
    rag: { summary: 'Tab\there, new\nline, café ✓', keywords: [] } },
];

async function sealAll(entries) {
  const out = [];
  let prev = GENESIS_PREV_HASH;
  for (const e of entries) {
    const s = await seal(e, prev);
    out.push(s);
    prev = s.integrity.hash;
  }
  return out;
}

test('og1_01_canonical_sorts_and_escapes', () => {
  console.log('Canary check: CHAIN = LINK -> seal');
  const shuffled = { status: 'green', rag: { summary: 'App started', keywords: ['startup'] },
    kind: 'app_start', entry_id: '01JCX4M8Q2W7Z9K3R5T6Y8B1N0', agent: 'app' };
  assert.equal(canonicalJson(shuffled),
    '{"agent":"app","entry_id":"01JCX4M8Q2W7Z9K3R5T6Y8B1N0","kind":"app_start","rag":{"keywords":["startup"],"summary":"App started"},"status":"green"}');
  assert.equal(canonicalJson({ s: 'Tab\there "q" \\ café ✓' }), '{"s":"Tab\\there \\"q\\" \\\\ café ✓"}');
});

test('og1_01_refuses_fractions', () => {
  assert.throws(() => canonicalJson({ a: 1.5 }), /^Error: OG_LEDGER_FRACTION/);
  assert.throws(() => canonicalJson({ a: [undefined] }), /^Error: OG_LEDGER_BAD_VALUE/);
  assert.throws(() => canonicalJson({ a: () => 1 }), /^Error: OG_LEDGER_BAD_VALUE/);
});

test('og1_02_sha256_known_value', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('og1_02_refuses_non_string', async () => {
  await assert.rejects(() => sha256Hex(42), /^Error: OG_LEDGER_BAD_VALUE/);
});

test('og1_03_matches_python_reference', async () => {
  const sealed = await sealAll(VECTOR_ENTRIES);
  assert.equal(sealed[0].integrity.hash, 'f0a788111aaf6653cdb5c44161ec2f96943cdb629d376925be11f91b5abb2000');
  assert.equal(sealed[0].integrity.prev_hash, GENESIS_PREV_HASH);
  assert.equal(sealed[1].integrity.hash, 'd86defffd344aeae4d5256842b9ca6d04ee3fadb4857b93fded7738888314365');
  assert.equal(sealed[1].integrity.prev_hash, sealed[0].integrity.hash);
  assert.equal(await hashOf(sealed[1]), sealed[1].integrity.hash);
  assert.equal(VECTOR_ENTRIES[0].integrity, undefined, 'seal must not change its input');
});

test('og1_03_refuses_bad_prev_hash', async () => {
  await assert.rejects(() => seal(VECTOR_ENTRIES[0], 'ABC'), /^Error: OG_LEDGER_BAD_HASH/);
  await assert.rejects(() => seal(VECTOR_ENTRIES[0], 'F'.repeat(64)), /^Error: OG_LEDGER_BAD_HASH/);
});

test('og1_04_intact_chain_verifies', async () => {
  const sealed = await sealAll(VECTOR_ENTRIES);
  const r = await verifyChain(sealed);
  assert.equal(r.ok, true);
  assert.equal(r.checked, 2);
  assert.equal(r.lastGoodHash, sealed[1].integrity.hash);
});

test('og1_04_detects_edit_and_deletion', async () => {
  const sealed = await sealAll(VECTOR_ENTRIES);
  const edited = [sealed[0], { ...sealed[1], status: 'red' }];
  const r1 = await verifyChain(edited);
  assert.deepEqual([r1.ok, r1.firstBadIndex, r1.reason, r1.lastGoodHash],
    [false, 1, 'content changed', sealed[0].integrity.hash]);
  const r2 = await verifyChain([sealed[1]]);
  assert.deepEqual([r2.ok, r2.firstBadIndex, r2.reason], [false, 0, 'broken link']);
  const r3 = await verifyChain([VECTOR_ENTRIES[0]]);
  assert.deepEqual([r3.ok, r3.firstBadIndex, r3.reason], [false, 0, 'missing integrity block']);
});

test('og1_05_builds_entry_with_local_time', () => {
  const e = buildEntry({ agent: 'app', kind: 'app_start', correlationId: 'OG-APP-20251113-001',
    summary: 'App started', keywords: ['startup'], status: 'green', nowMs: 1763068140000,
    entryId: '01JCX4M8Q2W7Z9K3R5T6Y8B1N0' });
  assert.equal(e.timestamp_local, '2025-11-13 13:09 America/Vancouver');
  assert.equal(e.timestamp_utc, '2025-11-13T21:09:00Z');
  assert.equal(e['@context'], 'https://schema.org');
  assert.equal(e['@type'], 'Action');
  assert.deepEqual(e.rag, { summary: 'App started', keywords: ['startup'] });
  assert.equal('payload' in e, false);
  const zeros = () => new Uint8Array(10);
  const a = ulid(1763068140000, zeros);
  const b = ulid(1763068140001, zeros);
  assert.match(a, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.ok(a < b, 'ulid sorts by time');
  assert.match(buildEntry({ agent: 'app', kind: 'crash', correlationId: 'OG-APP-20251113-002',
    summary: 'x', nowMs: 1763068140000 }).entry_id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
});

test('og1_05_refuses_wrong_writer', () => {
  assert.throws(() => buildEntry({ agent: 'app', kind: 'approval', correlationId: 'OG-APP-20251113-003',
    summary: 'no', nowMs: 1763068140000 }), /^Error: OG_LEDGER_NOT_ALLOWED/);
  assert.throws(() => buildEntry({ agent: 'stranger', kind: 'app_start', correlationId: 'OG-APP-20251113-004',
    summary: 'no', nowMs: 1763068140000 }), /^Error: OG_LEDGER_NOT_ALLOWED/);
});
