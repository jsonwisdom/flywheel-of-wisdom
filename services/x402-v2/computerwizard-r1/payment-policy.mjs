export const TESTNET_POLICY = Object.freeze({
  mode: 'testnet_only',
  rejectMainnet: true,
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '10000',
  allowedPayTo: '0x65891F97db01C8fC9F76f4DFE65Bd44F8261f1B0',
  excludedReceivers: Object.freeze(['0xA380552a27b0a5a2874Ea7AA52CAC09f542002E8'])
});

export function normalizeAddr(addr) {
  return String(addr || '').trim().toLowerCase();
}

/**
 * Unique nonce scope binding: payer + network + asset + nonce.
 * Request body MUST NOT alter the replay reservation key so changing the request body
 * cannot reuse the same payment authorization.
 */
export function nonceScopeKey({ payer, network, asset, nonce }) {
  if (!payer || !network || !asset || !nonce) {
    throw new Error('MISSING_NONCE_SCOPE_FIELD');
  }
  return `${normalizeAddr(payer)}|${String(network).trim()}|${normalizeAddr(asset)}|${String(nonce).trim().toLowerCase()}`;
}

export function validateStartupPolicy(cfg) {
  if (cfg.network !== TESTNET_POLICY.network) {
    return { ok: false, status: 400, reason: 'MAINNET_OR_WRONG_NETWORK_REJECTED' };
  }
  if (normalizeAddr(cfg.payTo) !== normalizeAddr(TESTNET_POLICY.allowedPayTo)) {
    return { ok: false, status: 400, reason: 'RECEIVER_NOT_ALLOWLISTED' };
  }
  if (TESTNET_POLICY.excludedReceivers.map(normalizeAddr).includes(normalizeAddr(cfg.payTo))) {
    return { ok: false, status: 400, reason: 'EXCLUDED_RECEIVER_A380' };
  }
  return { ok: true };
}

export function validatePaymentAuth(auth, { nowSec = Math.floor(Date.now() / 1000), policy = TESTNET_POLICY } = {}) {
  if (!auth || typeof auth !== 'object') {
    return { ok: false, status: 402, reason: 'INVALID_PAYMENT_PAYLOAD' };
  }
  if (auth.network !== policy.network) {
    return { ok: false, status: auth.network === 'eip155:8453' ? 400 : 402, reason: 'WRONG_NETWORK' };
  }
  if (normalizeAddr(auth.asset) !== normalizeAddr(policy.asset)) {
    return { ok: false, status: 402, reason: 'WRONG_ASSET' };
  }
  const toNorm = normalizeAddr(auth.payTo);
  if (policy.excludedReceivers.map(normalizeAddr).includes(toNorm)) {
    return { ok: false, status: 402, reason: 'EXCLUDED_RECEIVER_A380' };
  }
  if (toNorm !== normalizeAddr(policy.allowedPayTo)) {
    return { ok: false, status: 402, reason: 'RECEIVER_NOT_ALLOWLISTED' };
  }
  if (String(auth.amount) !== String(policy.amount)) {
    return { ok: false, status: 402, reason: 'WRONG_AMOUNT' };
  }
  if (!/^0x[0-9a-f]{40}$/i.test(auth.payer) || !/^0x[0-9a-f]{64}$/i.test(auth.nonce)) {
    return { ok: false, status: 402, reason: 'MISSING_PAYER_OR_NONCE' };
  }
  if (!Number.isSafeInteger(auth.validBefore) || auth.validBefore <= nowSec) {
    return { ok: false, status: 402, reason: 'EXPIRED_AUTHORIZATION' };
  }
  if (!Number.isSafeInteger(auth.validAfter) || auth.validAfter > nowSec) {
    return { ok: false, status: 402, reason: 'AUTHORIZATION_NOT_YET_VALID' };
  }
  return { ok: true, nonceKey: nonceScopeKey(auth) };
}
