import { performance } from 'node:perf_hooks';
import { computeCanonicalReceipt } from './canonicalization.mjs';

const iterations = 10000;
const sample = { b: 1, a: 2, nested: { z: true, m: [3, 2, 1], k: 'computerwizard_001' } };

const t0 = performance.now();
let last = null;
for (let i = 0; i < iterations; i++) {
  last = computeCanonicalReceipt(sample);
}
const elapsedMs = performance.now() - t0;
console.log(JSON.stringify({
  iterations,
  totalMs: Number(elapsedMs.toFixed(3)),
  avgMsPerCall: Number((elapsedMs / iterations).toFixed(6)),
  callsPerSecond: Math.round((iterations / elapsedMs) * 1000),
  sampleSha256: last.sha256,
  sampleSha3_256: last.sha3_256
}, null, 2));
