/**
 * Servidor de apoio PayPay AO (JPires).
 * Implementa a assinatura/criação de pedidos conforme a documentação:
 * https://portal.paypayafrica.com/dist/guide/apidoc_pt.html
 *
 * ⚠️ CONFIRMAR: credenciais reais no .env antes de usar em produção.
 * Nunca expor a chave privada no frontend.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

function loadEnv() {
  try {
    const txt = fs.readFileSync(new URL('./.env', import.meta.url), 'utf8');
    for (const line of txt.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
    }
  } catch { /* usa variáveis de ambiente do sistema */ }
}
loadEnv();

const CFG = {
  apiUrl: process.env.PAYPAY_API_URL || 'https://gateway.paypayafrica.com',
  partnerId: process.env.PAYPAY_PARTNER_ID || '',
  privateKey: (process.env.PAYPAY_PRIVATE_KEY_BASE64 || '').replace(/\s+/g, ''),
  saleProductCode: process.env.PAYPAY_SALE_PRODUCT_CODE || '',
  paypayPublicKey: (process.env.PAYPAY_PUBLIC_KEY_BASE64 || '').replace(/\s+/g, ''),
  notifyUrl: process.env.PAYPAY_NOTIFY_URL || '',
  port: Number(process.env.PORT || 8787),
  corsOrigin: process.env.CORS_ORIGIN || '*',
};

function required(name, value) {
  if (!value) throw new Error(`Configuração em falta: ${name}`);
  return value;
}

function pemFromBase64(base64, type) {
  const clean = base64.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const body = clean.match(/.{1,64}/g)?.join('\n') || clean;
  return `-----BEGIN ${type}-----\n${body}\n-----END ${type}-----\n`;
}

function encryptBizContent(obj, privateKeyBase64) {
  // Doc 2.3: JSON -> RSA private-key encrypt (PKCS1 v1.5) em blocos -> base64.
  const pem = pemFromBase64(privateKeyBase64, 'PRIVATE KEY');
  const key = crypto.createPrivateKey(pem);
  const keyLen = key.asymmetricKeyDetails.modulusLength;
  const max = keyLen / 8 - 11; // PKCS1 padding
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const chunks = [];
  for (let off = 0; off < buf.length; off += max) {
    chunks.push(crypto.privateEncrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, buf.subarray(off, off + max)));
  }
  return Buffer.concat(chunks).toString('base64');
}

function formatSignText(params) {
  // Doc 2.4.1: ordenar ASCII, ignorar vazios/sign/sign_type, juntar key=value&...
  return Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type')
    .filter((k) => params[k] !== null && params[k] !== undefined && params[k] !== '')
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
}

function createSign(text, privateKeyBase64) {
  // Doc 2.4.2: SHA1withRSA, chave privada do comerciante.
  const pem = pemFromBase64(privateKeyBase64, 'PRIVATE KEY');
  const sign = crypto.createSign('RSA-SHA1');
  sign.update(Buffer.from(text, 'utf8'));
  return sign.sign(pem).toString('base64');
}

function verifySign(text, signText, publicKeyBase64) {
  // Doc 4: verificar notificação com chave pública do PayPay.
  const pem = pemFromBase64(publicKeyBase64, 'PUBLIC KEY');
  const verify = crypto.createVerify('RSA-SHA1');
  verify.update(Buffer.from(text, 'utf8'));
  return verify.verify(pem, signText, 'base64');
}

function timestampAngola() {
  // Doc 2.3: fuso horário de Angola (GMT+1).
  const d = new Date(Date.now() + 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function requestNo() {
  return crypto.randomUUID().replace(/-/g, '');
}

async function callPayPay(service, bizContent) {
  required('PAYPAY_PARTNER_ID', CFG.partnerId);
  required('PAYPAY_PRIVATE_KEY_BASE64', CFG.privateKey);
  required('PAYPAY_SALE_PRODUCT_CODE', CFG.saleProductCode);

  const params = {
    charset: 'UTF-8',
    biz_content: encryptBizContent(bizContent, CFG.privateKey),
    partner_id: CFG.partnerId,
    service,
    request_no: requestNo(),
    format: 'JSON',
    sign_type: 'RSA',
    version: '1.0',
    timestamp: timestampAngola(),
    language: 'pt',
  };
  params.sign = createSign(formatSignText(params), CFG.privateKey);

  // Doc 2.5: url-encode dos valores antes do envio.
  const encoded = {};
  for (const [k, v] of Object.entries(params)) encoded[k] = encodeURIComponent(String(v));

  const res = await fetch(CFG.apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(encoded),
  });
  const data = await res.json();
  if (data.code !== 'S0001') {
    const err = new Error(data.sub_msg || data.msg || 'Erro PayPay');
    err.paypay = data;
    throw err;
  }
  return data;
}

function json(res, status, body) {
  const origin = CFG.corsOrigin || '*';
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST,GET,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

function parseFormUrlEncoded(text) {
  const out = {};
  for (const part of text.split('&')) {
    if (!part) continue;
    const [k, v = ''] = part.split('=');
    out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, ' '));
  }
  return out;
}

async function handleCreate(req, res) {
  const body = JSON.parse(await readBody(req));
  const amount = String(body.amount || '').trim();
  const outTradeNo = String(body.out_trade_no || '').trim();
  const subject = String(body.subject || 'Consulta jurídica — JPires').slice(0, 200);
  const method = body.method === 'reference' ? 'reference' : 'instant';

  if (!/^\d+(\.\d{1,2})?$/.test(amount)) return json(res, 400, { ok: false, error: 'Valor inválido.' });
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(outTradeNo)) return json(res, 400, { ok: false, error: 'Número de pedido inválido.' });

  const tradeInfo = {
    currency: 'AOA',
    out_trade_no: outTradeNo,
    payee_identity: CFG.partnerId,
    payee_identity_type: '1',
    price: amount,
    quantity: '1',
    subject,
    total_amount: amount,
  };

  const biz = {
    cashier_type: 'SDK',
    payer_ip: body.payer_ip || '0.0.0.0',
    sale_product_code: CFG.saleProductCode,
    timeout_express: '2h',
    trade_info: tradeInfo,
  };

  if (method === 'reference') {
    // Doc 3.3: MULTICAIXA Reference (mínimo 1000 Kz).
    biz.pay_method = { pay_product_code: '31', amount, bank_code: 'REF' };
  }
  // instant_trade (3.1) não precisa de pay_method.

  const data = await callPayPay('instant_trade', biz);
  const bc = data.biz_content || {};
  return json(res, 200, {
    ok: true,
    method,
    out_trade_no: bc.out_trade_no,
    trade_no: bc.trade_no,
    status: bc.status,
    dynamic_link: bc.dynamic_link || null,
    trade_token: bc.trade_token || null,
    reference_id: bc.reference_id || null,
    entity_id: bc.entity_id || null,
  });
}

async function handleQuery(reqUrl, res) {
  const outTradeNo = reqUrl.searchParams.get('out_trade_no') || '';
  if (!/^[A-Za-z0-9_-]{6,32}$/.test(outTradeNo)) return json(res, 400, { ok: false, error: 'Número de pedido inválido.' });
  const data = await callPayPay('trade_query', { out_trade_no: outTradeNo });
  return json(res, 200, { ok: true, trade: data.biz_content || null });
}

async function handleNotify(req, res) {
  // Doc 4: application/x-www-form-urlencoded, verificar assinatura com chave pública PayPay.
  const raw = await readBody(req);
  const params = parseFormUrlEncoded(raw);
  const sign = params.sign;
  if (CFG.paypayPublicKey && sign) {
    const text = formatSignText(params);
    const valido = verifySign(text, sign, CFG.paypayPublicKey);
    if (!valido) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('invalid signature');
    }
  }
  // ⚠️ CONFIRMAR: aqui deve gravar/actualizar o estado do pedido no seu sistema.
  console.log('[PayPay notify]', params.out_trade_no, params.status, params.inner_trade_no);
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  return res.end('success');
}

const server = http.createServer(async (req, res) => {
  const origin = CFG.corsOrigin || '*';
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST,GET,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    });
    return res.end();
  }

  const url = new URL(req.url || '/', `http://localhost:${CFG.port}`);
  try {
    if (req.method === 'POST' && url.pathname === '/api/paypay/create') return await handleCreate(req, res);
    if (req.method === 'GET' && url.pathname === '/api/paypay/query') return await handleQuery(url, res);
    if (req.method === 'POST' && url.pathname === '/api/paypay/notify') return await handleNotify(req, res);
    return json(res, 404, { ok: false, error: 'Não encontrado.' });
  } catch (e) {
    console.error(e);
    return json(res, 500, { ok: false, error: e.message || 'Erro interno.', detail: e.paypay?.sub_msg || undefined });
  }
});

server.listen(CFG.port, () => {
  console.log(`PayPay server a correr em http://localhost:${CFG.port}`);
  console.log('⚠️ CONFIRMAR: configure o .env com credenciais reais antes de produção.');
});
