import crypto from 'node:crypto';

/**
 * Deterministic RFC 8785 (JCS) JSON Canonicalization for JSON values.
 * Handles objects (UTF-16 code unit key sort), arrays, strings, booleans, null, finite numbers.
 */
export function canonicalizeJcs(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('RFC 8785 forbids non-finite numbers (NaN, Infinity, -Infinity)');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (t === 'string') {
    if (!value.isWellFormed()) throw new TypeError("INVALID_UNICODE");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => {
      if (item === undefined || typeof item === 'function' || typeof item === 'symbol') {
        throw new TypeError("INVALID_JSON_VALUE");
      }
      return canonicalizeJcs(item);
    }).join(',') + ']';
  }
  if (t === 'object') {
    const keys = Object.keys(value)
      
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return '{' + keys.map((k) => `${canonicalizeJcs(k)}:${canonicalizeJcs(value[k])}`).join(',') + '}';
  }
  throw new TypeError(`Unsupported JSON value type: ${t}`);
}

/**
 * Compute unsigned SHA-256 and SHA3-256 digests of an input value via RFC 8785 JCS.
 * Never claims signature or authority.
 */
export function computeCanonicalReceipt(input) {
  const canonical = canonicalizeJcs(input);
  const buf = Buffer.from(canonical, 'utf8');
  return {
    canonical,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    sha3_256: crypto.createHash('sha3-256').update(buf).digest('hex'),
    signed: false,
    authorityCreated: false
  };
}
