'use strict';
// Draft: do not deploy until shared quota filtering and integration are reviewed.
const { timingSafeEqual } = require('node:crypto');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ADDRESS = /^F[1-9A-HJ-NP-Za-km-z]{20,80}$/;
const TXID = /^[a-f0-9]{64}$/i;
function createMinerWithdrawal({ db, rpc, env, respond, body, unusedPayoutJournal }) {
  const key = Buffer.from(env.MINER_GATEWAY_API_KEY || '');
  const configured = key.length >= 32 && !key.equals(Buffer.from(env.GATEWAY_API_KEY || ''));
  const max = Number(env.MINER_MAX_ATOMS_24H);
  const reserve = Number(env.MINER_WALLET_RESERVE_ATOMS);
  const enabled = () => configured && env.PAYMENTS_ENABLED === 'true' &&
    env.MINER_PAYMENTS_ENABLED === 'true' && Number.isSafeInteger(max) &&
    max >= 100000000 && Number.isSafeInteger(reserve) && reserve >= 0;
  const lookup = db.prepare('SELECT * FROM payout_v2 WHERE request_id=?');
  const insert = db.prepare("INSERT INTO payout_v2(request_id,address,amount_sat,status) VALUES(?,?,?,'processing')");
  const finish = db.prepare("UPDATE payout_v2 SET status=?,txid=?,error=?,updated_at=CURRENT_TIMESTAMP WHERE request_id=? AND status='processing'");
  const spent = db.prepare("SELECT COALESCE(SUM(amount_sat),0) AS n FROM payout_v2 WHERE request_id LIKE 'miner:%' AND status IN ('processing','uncertain','sent') AND created_at >= datetime('now','-24 hours')");
  function reply(res,row) {
    return respond(res,200,{request_id:row.request_id.slice(6),address:row.address,
      amount_atoms:String(row.amount_sat),status:row.status==='sent' && TXID.test(row.txid||'')?'sent':row.status==='miner_not_sent_final'?'not_sent_final':'unknown',
      broadcast_forbidden:row.status==='miner_not_sent_final',
      txid:row.status==='sent'?row.txid:null});
  }
  return async function handle(req,res) {
    const supplied = Buffer.from(typeof req.headers['x-api-key']==='string'?req.headers['x-api-key']:'');
    if (!configured || supplied.length!==key.length || !timingSafeEqual(supplied,key))
      return respond(res,401,{error:'Unauthorized'});
    const url = new URL(req.url,'http://localhost');
    if (url.pathname !== '/internal/miner-withdrawal') return respond(res,404,{error:'Not found'});
    if (req.method==='GET') {
      if (url.searchParams.get('quota') === '1' && url.searchParams.size === 1) {
        if (!enabled()) return respond(res,503,{error:'Miner payments disabled'});
        return respond(res,200,{available_atoms:String(Math.max(0,max-spent.get().n))});
      }
      const id=url.searchParams.get('request_id');
      if (!UUID.test(id||'') || url.searchParams.size!==1) return respond(res,400,{error:'Invalid ID'});
      const row=lookup.get('miner:'+id);
      return row?reply(res,row):respond(res,404,{error:'Unknown request'});
    }
    if (req.method!=='POST'||url.search) return respond(res,405,{error:'Method not allowed'});
    if (!enabled()) return respond(res,503,{error:'Miner payments disabled'});
    let input;
    try { input=await body(req); } catch { return respond(res,400,{error:'Invalid body'}); }
    const {request_id:id,address,amount_atoms:atoms}=input||{};
    if(typeof id!=='string'||!UUID.test(id)||typeof address!=='string'||!ADDRESS.test(address)||
       typeof atoms!=='string'||!/^[1-9]\d{0,14}$/.test(atoms))
      return respond(res,400,{error:'Invalid withdrawal'});
    const amount=Number(atoms);
    if(!Number.isSafeInteger(amount)||amount<100000000)
      return respond(res,400,{error:'Amount outside policy'});
    const journalId='miner:'+id;
    const prior=lookup.get(journalId);
    if(prior) return prior.address===address&&prior.amount_sat===amount?reply(res,prior):respond(res,409,{error:'Conflicting request'});
    let valid;
    try { valid = (await rpc('validateaddress',[address]))?.isvalid === true; }
    catch { return respond(res,503,{error:'Wallet unavailable'}); }
    try {
      db.exec('BEGIN IMMEDIATE');
      const existing = lookup.get(journalId);
      if(existing){
        db.exec('ROLLBACK');
        return existing.address===address&&existing.amount_sat===amount?reply(res,existing):respond(res,409,{error:'Conflicting request'});
      }
      if(!valid || amount>max || spent.get().n+amount>max){
        insert.run(journalId,address,amount);
        finish.run('miner_not_sent_final',null,'Invalid destination or insufficient quota; no broadcast attempted',journalId);
        db.exec('COMMIT');
        return reply(res,lookup.get(journalId));
      }
      if(!unusedPayoutJournal(db)){
        db.exec('ROLLBACK');
        return respond(res,409,{error:'Payment unavailable; inspect existing request'});
      }
      insert.run(journalId,address,amount);
      db.exec('COMMIT');
    } catch {
      try{db.exec('ROLLBACK');}catch{}
      return respond(res,503,{error:'Journal unavailable'});
    }
    // Hold shared journal lock across balance check and broadcast.
    try {
      const balance=await rpc('getbalance');
      const available=Math.floor(balance*100000000);
      if(typeof balance!=='number'||!Number.isSafeInteger(available)||
         available-amount<reserve+2000000) {
        finish.run('miner_not_sent_final',null,'Insufficient funds; no broadcast attempted',journalId);
        return respond(res,503,{error:'Insufficient available funds'});
      }
    } catch {
      try{finish.run('miner_not_sent_final',null,'Balance unavailable; no broadcast attempted',journalId);}catch{}
      return respond(res,503,{error:'Wallet unavailable'});
    }
    try {
      const txid=await rpc('sendtoaddress',[address,amount/100000000]);
      if(typeof txid!=='string'||!TXID.test(txid))throw Error('Invalid RPC result');
      finish.run('sent',txid,null,journalId);
      return reply(res,lookup.get(journalId));
    } catch {
      try{finish.run('uncertain',null,'Manual reconciliation required',journalId);}catch{}
      return respond(res,503,{error:'Outcome unknown; do not retry with a new ID'});
    }
  };
}
module.exports={createMinerWithdrawal};
