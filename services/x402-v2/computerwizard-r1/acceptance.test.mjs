import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { canonicalizeJcs, computeCanonicalReceipt } from './canonicalization.mjs';
import { TESTNET_POLICY, validatePaymentAuth, validateStartupPolicy } from './payment-policy.mjs';
import { SettlementLedger } from './settlement-recovery.mjs';
import { recordMoneyMachineEntry } from './accounting.mjs';

const NOW = Math.floor(Date.now() / 1000);
const BASE_AUTH = {
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  payTo: '0x65891F97db01C8fC9F76f4DFE65Bd44F8261f1B0',
  payer: '0x1111111111111111111111111111111111111111',
  amount: '10000',
  nonce: '0x' + 'ab'.repeat(32),
  validAfter: NOW - 10,
  validBefore: NOW + 60
};

function makeFacilitator({ verifyOk = true, settleOk = true } = {}) {
  const settledMap = new Map();
  let settleCalls = 0;
  return {
    get settleCalls() { return settleCalls; },
    async verify() { return { isValid: verifyOk }; },
    async settle(_auth, nonceKey) {
      settleCalls += 1;
      if (!settleOk) return { success: false };
      const txHash = '0x' + crypto.createHash('sha256').update(nonceKey).digest('hex');
      settledMap.set(nonceKey, { settled: true, txHash });
      return { success: true, txHash };
    },
    async lookupSettlement(nonceKey) {
      return settledMap.get(nonceKey) || null;
    }
  };
}

test('01. Invalid payment payload rejected (402)', () => {
  const res = validatePaymentAuth(null, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.status, 402);
});

test('02. Wrong network / mainnet rejected (400)', () => {
  const res = validatePaymentAuth({ ...BASE_AUTH, network: 'eip155:8453' }, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
  const startup = validateStartupPolicy({ network: 'eip155:8453', payTo: BASE_AUTH.payTo });
  assert.equal(startup.ok, false);
});

test('03. Wrong asset rejected (402)', () => {
  const res = validatePaymentAuth({ ...BASE_AUTH, asset: '0x0000000000000000000000000000000000000000' }, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'WRONG_ASSET');
});

test('04. Wrong receiver rejected; allowlist permits only PC Wallet 2 and blocks A380', () => {
  const a380 = validatePaymentAuth({ ...BASE_AUTH, payTo: '0xA380552a27b0a5a2874Ea7AA52CAC09f542002E8' }, { nowSec: NOW });
  assert.equal(a380.ok, false);
  assert.equal(a380.reason, 'EXCLUDED_RECEIVER_A380');
  const other = validatePaymentAuth({ ...BASE_AUTH, payTo: '0x9999999999999999999999999999999999999999' }, { nowSec: NOW });
  assert.equal(other.ok, false);
  assert.equal(other.reason, 'RECEIVER_NOT_ALLOWLISTED');
});

test('05. Wrong amount rejected (402)', () => {
  const res = validatePaymentAuth({ ...BASE_AUTH, amount: '9999' }, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'WRONG_AMOUNT');
});

test('06. Expired authorization rejected (402)', () => {
  const res = validatePaymentAuth({ ...BASE_AUTH, validBefore: NOW - 1 }, { nowSec: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'EXPIRED_AUTHORIZATION');
});

test('07. Duplicate request with mutated body blocked by payer|network|asset|nonce scope', async () => {
  const ledger = new SettlementLedger();
  const fac = makeFacilitator();
  const r1 = await ledger.processRequest({
    auth: BASE_AUTH,
    rawRequestBody: '{"b":1,"a":2}',
    inputJson: { b: 1, a: 2 },
    facilitator: fac,
    deliverFn: async () => ({ ok: true })
  });
  assert.equal(r1.status, 200);
  const r2 = await ledger.processRequest({
    auth: BASE_AUTH,
    rawRequestBody: '{"b":999,"a":2}',
    inputJson: { b: 999, a: 2 },
    facilitator: fac,
    deliverFn: async () => ({ ok: true })
  });
  assert.equal(r2.status, 409);
  assert.equal(r2.reason, 'REPLAY_NONCE_ALREADY_BOUND_TO_DIFFERENT_REQUEST');
  assert.equal(fac.settleCalls, 1);
});

test('08. Settlement failure yields no delivery', async () => {
  const ledger = new SettlementLedger();
  const fac = makeFacilitator({ settleOk: false });
  const r = await ledger.processRequest({
    auth: BASE_AUTH,
    rawRequestBody: '{"a":1}',
    inputJson: { a: 1 },
    facilitator: fac,
    deliverFn: async () => ({ ok: true })
  });
  assert.equal(r.status, 402);
  assert.equal(r.delivered, false);
});

test('09. Delivery failure after settlement preserves exact response bytes for retry', async () => {
  const ledger = new SettlementLedger();
  const fac = makeFacilitator();
  const r1 = await ledger.processRequest({
    auth: BASE_AUTH,
    rawRequestBody: '{"a":1}',
    inputJson: { a: 1 },
    facilitator: fac,
    deliverFn: async () => ({ ok: false })
  });
  assert.equal(r1.status, 503);
  assert.equal(r1.settled, true);
  assert.equal(r1.delivered, false);
  const r2 = await ledger.processRequest({
    auth: BASE_AUTH,
    rawRequestBody: '{"a":1}',
    inputJson: { a: 1 },
    facilitator: fac,
    deliverFn: async () => ({ ok: true })
  });
  assert.equal(r2.status, 200);
  assert.equal(r2.replayed, true);
  assert.equal(r2.delivered, true);
  assert.equal(fac.settleCalls, 1);
});

test('10. Crash recovery after external settlement before local persistence without double settle', async () => {
  const ledger = new SettlementLedger();
  const fac = makeFacilitator();
  await assert.rejects(
    () => ledger.processRequest({
      auth: BASE_AUTH,
      rawRequestBody: '{"x":42}',
      inputJson: { x: 42 },
      facilitator: fac,
      deliverFn: async () => ({ ok: true }),
      simulatePostSettleCrash: true
    }),
    /SIMULATED_CRASH_AFTER_EXTERNAL_SETTLEMENT/
  );
  const recovered = await ledger.processRequest({
    auth: BASE_AUTH,
    rawRequestBody: '{"x":42}',
    inputJson: { x: 42 },
    facilitator: fac,
    deliverFn: async () => ({ ok: true })
  });
  assert.equal(recovered.status, 200);
  assert.equal(recovered.recoveredFromExternalSettle, true);
  assert.equal(fac.settleCalls, 1);
});

test('11. Canonicalization mismatch / non-finite number rejected', () => {
  assert.equal(canonicalizeJcs({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.throws(() => canonicalizeJcs({ x: Infinity }), TypeError);
});

test('12. Receipt verification matches independent SHA-256 and SHA3-256 vectors', () => {
  const r = computeCanonicalReceipt({ b: 1, a: 2 });
  const expected = '{"a":2,"b":1}';
  assert.equal(r.canonical, expected);
  assert.equal(r.sha256, crypto.createHash('sha256').update(expected).digest('hex'));
  assert.equal(r.sha3_256, crypto.createHash('sha3-256').update(expected).digest('hex'));
  assert.equal(r.signed, false);
  assert.equal(r.authorityCreated, false);
});

test('13. Testnet excludes commercial revenue while recording operating expenses separately', () => {
  const entry = recordMoneyMachineEntry({
    environment: 'testnet',
    network: TESTNET_POLICY.network,
    grossAtomicAmount: '10000',
    computeCostUsd: 0.0001,
    infraCostUsd: 0.0002,
    txHash: '0xdeadbeef'
  });
  assert.equal(entry.commercialRevenueUsd, 0);
  assert.equal(entry.operatingExpensesUsd, 0.00030000000000000003);
  assert.equal(entry.netOperatingPositionUsd, -0.00030000000000000003);
  assert.equal(entry.AUTOMATIC_PAYOUT, false);
  assert.equal(entry.AUTHORITY_CREATED, false);
});
