import crypto from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validatePaymentAuth} from './payment-policy.mjs';
import {computeCanonicalReceipt,canonicalizeJcs} from './canonicalization.mjs';
import {recordMoneyMachineEntry} from './accounting.mjs';
export const sha256Hex=b=>crypto.createHash('sha256').update(b).digest('hex');
const deny=(status,reason)=>({status,reason,settled:false,delivered:false});
// Offline adapter contract only. No real facilitator or signing implementation.
export class SettlementLedger {
 constructor(path=join(mkdtempSync(join(tmpdir(),'cw-r1-')),'ledger.sqlite')){
  if(path===':memory:')throw Error('PERSISTENCE_REQUIRED');this.path=path;this.db=new DatabaseSync(path);
  this.db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS reservations (key TEXT PRIMARY KEY, body TEXT NOT NULL, auth TEXT NOT NULL, response BLOB NOT NULL, digest TEXT NOT NULL, state TEXT NOT NULL, tx TEXT UNIQUE, accounting TEXT);`);
 }
 close(){this.db.close()}
 getByNonceKey(k){return this.db.prepare('SELECT * FROM reservations WHERE key=?').get(k)}
 async processRequest({auth,rawRequestBody,inputJson,facilitator,deliverFn,simulatePostSettleCrash=false}){
  const v=validatePaymentAuth(auth);if(!v.ok)return deny(v.status,v.reason);
  const k=v.nonceKey;let parsed,body,authHash;
  try{if(typeof rawRequestBody!=='string'||Buffer.byteLength(rawRequestBody)>32768)throw Error();parsed=JSON.parse(rawRequestBody);if(canonicalizeJcs(parsed)!==canonicalizeJcs(inputJson))throw Error();body=sha256Hex(rawRequestBody);authHash=sha256Hex(canonicalizeJcs(auth));}catch{return deny(400,'REQUEST_BINDING_INVALID')}
  let row=this.getByNonceKey(k),fresh=false;
  if(!row){const response=Buffer.from(JSON.stringify({ok:true,network:auth.network,requestBodySha256:body,receipt:computeCanonicalReceipt(parsed)}));const ins=this.db.prepare("INSERT OR IGNORE INTO reservations VALUES(?,?,?,?,?,'verifying',NULL,NULL)").run(k,body,authHash,response,sha256Hex(response));fresh=ins.changes===1;row=this.getByNonceKey(k)}
  if(row.body!==body)return deny(409,'REPLAY_NONCE_ALREADY_BOUND_TO_DIFFERENT_REQUEST');
  if(row.auth!==authHash)return deny(409,'AUTHORIZATION_BINDING_MISMATCH');
  let settled=false,recovered=false;
  const persist=tx=>{if(!/^0x[0-9a-f]{64}$/i.test(tx??''))throw Error('INVALID_TX');const accounting=recordMoneyMachineEntry({environment:'testnet',network:auth.network,grossAtomicAmount:auth.amount,txHash:tx});this.db.prepare("UPDATE reservations SET state='settled_pending_delivery',tx=?,accounting=? WHERE key=? AND state='settling_external'").run(tx.toLowerCase(),JSON.stringify(accounting),k)};
  if(fresh){let verified;try{verified=await facilitator.verify(auth)}catch{return deny(503,'VERIFY_UNKNOWN')};if(verified?.isValid!==true){this.db.prepare("UPDATE reservations SET state='rejected' WHERE key=?").run(k);return deny(402,'FACILITATOR_VERIFY_FAILED')}
   this.db.prepare("UPDATE reservations SET state='settling_external' WHERE key=? AND state='verifying'").run(k);
   let result;try{result=await facilitator.settle(auth,k)}catch{return deny(503,'SETTLEMENT_UNKNOWN')}
   if(result?.success!==true)return deny(402,'SETTLEMENT_FAILED');
   if(simulatePostSettleCrash)throw Error('SIMULATED_CRASH_AFTER_EXTERNAL_SETTLEMENT');
   try{persist(result.txHash)}catch{return deny(503,'SETTLEMENT_PERSISTENCE_HOLD')}settled=true;
  }else if(row.state==='settling_external'){
   // Only a trusted offline adapter can supply reconciliation evidence. Missing capability holds forever, never resettles.
   let lookup;try{lookup=await facilitator.lookupSettlement?.(k)}catch{return deny(503,'RECONCILIATION_UNAVAILABLE')}
   if(lookup?.settled!==true)return deny(409,'SETTLEMENT_IN_FLIGHT_UNRESOLVED');try{persist(lookup.txHash)}catch{return deny(503,'RECONCILIATION_HOLD')}recovered=true;
  }
  row=this.getByNonceKey(k);if(!['settled_pending_delivery','delivered'].includes(row.state))return deny(409,'RESERVATION_HELD');
  const bytes=Buffer.from(row.response);if(sha256Hex(bytes)!==row.digest)return deny(503,'RESPONSE_INTEGRITY_FAILURE');
  let delivery;try{delivery=await deliverFn(bytes)}catch{};if(delivery?.ok!==true)return {...deny(503,'SETTLED_PENDING_DELIVERY'),settled,txHash:row.tx};
  this.db.prepare("UPDATE reservations SET state='delivered' WHERE key=?").run(k);
  return {status:200,settled,delivered:true,replayed:!fresh&&!recovered,recoveredFromExternalSettle:recovered,txHash:row.tx,responseBytes:bytes,responseSha256:row.digest};
 }
}
