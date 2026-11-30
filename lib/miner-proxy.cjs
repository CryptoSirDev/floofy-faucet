'use strict';
const https = require('node:https');
const { pipeline } = require('node:stream');
function createMinerProxy(origin) {
  const upstream = origin ? new URL(origin) : null;
  if (upstream && (upstream.protocol !== 'https:' || upstream.username || upstream.password || upstream.pathname !== '/' || upstream.search || upstream.hash)) throw new Error('Invalid MINER_ORIGIN');
  return function minerProxy(req, res, next) {
    const path = req.path;
    const asset = ['/miner.html','/miner.css','/miner-controls.js','/floofy-miner.png'].includes(path) || /^\/engine\/[a-zA-Z0-9_./-]+$/.test(path) && !path.split('/').includes('..');
    const balance = path === '/api/miner/balance';
    const withdraw = path === '/api/miner/withdraw';
    if (!asset && !balance && !withdraw) return next();
    if (req.method !== (withdraw ? 'POST' : 'GET') && !(asset && req.method === 'HEAD')) return res.sendStatus(405);
    if (!upstream) return res.sendStatus(503);
    const target = new URL(req.originalUrl, upstream);
    if (target.origin !== upstream.origin) return res.sendStatus(400);
    const headers = {};
    for (const name of ['content-type','content-length','accept']) if (req.headers[name]) headers[name] = req.headers[name];
    const request = https.request(target, {method:req.method,headers,timeout:20000}, response => {
      res.statusCode = response.statusCode;
      for (const name of ['content-type','content-length','cache-control','cross-origin-opener-policy','cross-origin-embedder-policy','cross-origin-resource-policy','x-content-type-options']) if (response.headers[name]) res.setHeader(name,response.headers[name]);
      pipeline(response,res,()=>{});
    });
    request.on('timeout',()=>request.destroy());
    request.on('error',()=>{ if (!res.headersSent) res.sendStatus(502); else res.destroy(); });
    res.on('close',()=>request.destroy());
    pipeline(req,request,()=>{});
  };
}
module.exports = {createMinerProxy};
