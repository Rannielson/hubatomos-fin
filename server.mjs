import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import {
  openDatabase, normalizeEmail, validEmail, checkPassword, takeLoginAttempt, clearEmailAttempts,
  createSession, sessionUser, revokeSession, sessionCookie,
} from './auth.mjs';
import { appName, loginPage } from './ui.mjs';
import { appRoutes } from './app-routes.mjs';
import { asaasWebhookPath, receiveAsaasWebhook } from './asaas-webhook.mjs';
import { activationPath,receiveActivation } from './activation-webhook.mjs';
import { docusealConfiguration,docusealWebhookPath,receiveDocusealWebhook,startDocusealSync } from './docuseal.mjs';
import { financialId } from './portfolio.mjs';
import { atomosSignConfig,startNativeSealing } from './atomossign.mjs';
import { signingRoutes } from './atomossign-routes.mjs';
import { asaas } from './providers.mjs';
import { trackPaymentLookups } from './payment-observations.mjs';

import { boletoOpenPath,boletoPixForLink,boletoPixPath,recordBoletoOpen } from './charges.mjs';
import { boletoPixPage } from './boleto-pix-ui.mjs';

const origin = new URL(process.env.APP_ORIGIN ?? 'http://localhost:3000');
const port = Number(process.env.PORT ?? origin.port) || (origin.protocol === 'https:' ? 443 : 80);
const secure = origin.protocol === 'https:';
const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
if (!secure && !local) throw new Error('Use HTTPS para publicar o sistema.');
const cookieName = secure ? '__Host-carteira' : 'carteira-dev';
const db = openDatabase();
if (process.env.DEMO_MODE==='1' && db.prepare("SELECT 1 FROM financial_accounts WHERE external_id<>'demonstracao' OR environment<>'sandbox'").get()) {
  throw new Error('Use um banco separado para a demonstração.');
}

const assets = new Map(Object.entries({
  '/styles.css': 'text/css; charset=utf-8',
  '/app.css': 'text/css; charset=utf-8',
  '/ui.js': 'text/javascript; charset=utf-8',
  '/fiscal-preview.css': 'text/css; charset=utf-8',
  '/fiscal-preview.js': 'text/javascript; charset=utf-8',
  '/calendar.css': 'text/css; charset=utf-8',
  '/calendar.js': 'text/javascript; charset=utf-8',
  '/dashboard-flow.css': 'text/css; charset=utf-8',
  '/dashboard-flow.js': 'text/javascript; charset=utf-8',
  '/cash-day.css': 'text/css; charset=utf-8',
  '/cash-day.js': 'text/javascript; charset=utf-8',
  '/charges-filters.css': 'text/css; charset=utf-8',
  '/charges-filters.js': 'text/javascript; charset=utf-8',
  '/customer-payments.css': 'text/css; charset=utf-8',
  '/customer-payments.js': 'text/javascript; charset=utf-8',
  '/customer-financial-situation.js': 'text/javascript; charset=utf-8',
  '/collection-rule.css': 'text/css; charset=utf-8',
  '/collection-rule.js': 'text/javascript; charset=utf-8',
  '/boleto-pix.css': 'text/css; charset=utf-8',
  '/boleto-batch.css': 'text/css; charset=utf-8',
  '/boleto-batch.js': 'text/javascript; charset=utf-8',
  '/charges-actions.css': 'text/css; charset=utf-8',
  '/charges-actions.js': 'text/javascript; charset=utf-8',
  '/app-motion.css': 'text/css; charset=utf-8',
  '/dashboard-summary.css': 'text/css; charset=utf-8',
  '/dashboard-summary.js': 'text/javascript; charset=utf-8',
  '/payable-payment.js': 'text/javascript; charset=utf-8',
  '/payable-payment.css': 'text/css; charset=utf-8',
  '/atomos-logo.png': 'image/png',
  '/atomossign/fonts/Allura-Regular.woff2': 'font/woff2',
  '/atomossign/fonts/GreatVibes-Regular.woff2': 'font/woff2',
  '/atomossign/fonts/Caveat-Variable.woff2': 'font/woff2',
  '/poppins-400.woff2': 'font/woff2',
  '/poppins-600.woff2': 'font/woff2',
}).map(([name, type]) => [name, { type, body: readFileSync(new URL('./public' + name, import.meta.url)) }]));
for (const file of ['pdf.min.mjs','pdf.worker.min.mjs']) {
  const body=readFileSync(new URL('./node_modules/pdfjs-dist/legacy/build/'+file,import.meta.url));
  assets.set('/fiscal-pdf/'+file, {
    type:'text/javascript; charset=utf-8',
    body,compressed:gzipSync(body),
  });
}

function send(res, status, body, type = 'text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(303, { Location: location });
  res.end();
}

async function readForm(req,maxBytes=8192) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

const signatures = docusealConfiguration();
let nativeSign;
try {
  nativeSign=atomosSignConfig();
} catch {
  console.warn('ÁtomosSign: configuração indisponível.');
}
const routeApp = appRoutes(db,{send,redirect,readForm,origin:origin.origin,signatures,nativeSign});
const routeSigning = signingRoutes(db,nativeSign,{send,redirect,readForm});
startDocusealSync(db,signatures);
startNativeSealing(db,nativeSign);
const activationAccount = process.env.DEMO_MODE==='1'
  ? financialId('sandbox','demonstracao')
  : financialId(process.env.ASAAS_ENVIRONMENT || 'production');
const asaasReader = process.env.DEMO_MODE!=='1' && process.env.ASAAS_READ_TOKEN
  ? asaas(process.env.ASAAS_READ_TOKEN,process.env.ASAAS_ENVIRONMENT || 'production') : undefined;

const pixReader=trackPaymentLookups(db,activationAccount,asaasReader);

const emailOpenImage=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  try {
    const { pathname:path, searchParams:params } = new URL(req.url, origin);
    if (req.method==='GET' && path==='/healthz') {
      db.prepare('SELECT 1').get();
      return send(res,200,'OK','text/plain; charset=utf-8');
    }
    if (path.startsWith(boletoOpenPath) && ['GET','HEAD'].includes(req.method)) {
      if (req.method==='GET' && path.endsWith('.gif')) recordBoletoOpen(db,path.slice(boletoOpenPath.length,-4));
      return send(res,200,req.method==='HEAD'?'':emailOpenImage,'image/gif');
    }
    if (path.startsWith(boletoPixPath)) {
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('X-Robots-Tag','noindex, nofollow');
      if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      if (!asaasReader) return send(res,404,boletoPixPage(null));
      try {
        const data=await boletoPixForLink(db,activationAccount,path.slice(boletoPixPath.length),pixReader);
        return send(res,data?200:404,boletoPixPage(data,data?'O código Pix está indisponível. Você pode consultar o boleto.':undefined));
      } catch {
        return send(res,404,boletoPixPage(null,'O código Pix não está disponível para este boleto.'));
      }
    }
    if (path===docusealWebhookPath) return await receiveDocusealWebhook(req,res,{db,provider:signatures,send});
    if (path===asaasWebhookPath) return await receiveAsaasWebhook(req,res,{db,account:activationAccount,secret:process.env.ASAAS_WEBHOOK_TOKEN,provider:asaasReader,send});
    if (path===activationPath) return await receiveActivation(req,res,{db,account:activationAccount,send});
    const asset = assets.get(path);
    if (req.method === 'GET' && asset) {
      res.setHeader('Cache-Control', 'public, max-age=300');
      if (asset.compressed) {
        res.setHeader('Vary','Accept-Encoding');
        const acceptsGzip=/(?:^|,)\s*gzip\s*(?:;\s*q\s*=\s*(?:1(?:\.0+)?|0\.\d*[1-9]\d*))?\s*(?=,|$)/i
          .test(req.headers['accept-encoding'] ?? '');
        if (acceptsGzip) {
          res.setHeader('Content-Encoding','gzip');
          return send(res,200,asset.compressed,asset.type);
        }
      }
      return send(res, 200, asset.body, asset.type);
    }
    if (await routeSigning(req,res,path) !== false) return;

    const token = (req.headers.cookie ?? '').split(/;\s*/)
      .find((item) => item.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
    const user = sessionUser(db, token);
    if (req.method === 'GET' && (path === '/' || path === '/login')) {
      if (user) return redirect(res, '/carteira');
      return path === '/' ? redirect(res, '/login') : send(res, 200, loginPage());
    }

    if (req.method === 'POST' && (path === '/login' || path === '/sair')) {
      if (req.headers.origin !== origin.origin) {
        return send(res, 403, 'Origem da solicitação inválida.', 'text/plain; charset=utf-8');
      }
      if (path === '/sair') {
        revokeSession(db, token);
        res.setHeader('Set-Cookie', sessionCookie(cookieName, secure));
        return redirect(res, '/login');
      }

      const form = await readForm(req);
      const email = normalizeEmail(form?.get('email') ?? '');
      const password = form?.get('password') ?? '';
      if (!validEmail(email) || !password || password.length > 128) {
        return send(res, 400, loginPage({ email: email.slice(0, 254), error: 'Preencha o e-mail e a senha para entrar.' }));
      }
      if (!takeLoginAttempt(db, email, req.socket.remoteAddress ?? 'unknown')) {
        res.setHeader('Retry-After', '900');
        return send(res, 429, loginPage({ email, error: 'Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.' }));
      }

      const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ? AND active = 1').get(email);
      if (!(await checkPassword(password, user?.password_hash))) {
        return send(res, 401, loginPage({ email, error: 'E-mail ou senha incorretos. Confira os dados e tente novamente.' }));
      }
      revokeSession(db, token);
      clearEmailAttempts(db, email);
      res.setHeader('Set-Cookie', sessionCookie(cookieName, secure, createSession(db, user.id)));
      return redirect(res, '/carteira');
    }

    if (await routeApp(req,res,{path,params,user}) !== false) return;
    return send(res, 404, 'Página não encontrada.', 'text/plain; charset=utf-8');
  } catch (error) {
    console.error('Falha ao atender solicitação:', error.code ?? error.name);
    if (!res.headersSent) send(res, 500, 'Ocorreu um erro. Tente novamente.', 'text/plain; charset=utf-8');
  }
});

server.listen(port, process.env.BIND_HOST ?? '127.0.0.1', () => {
  console.log(appName + ' disponível em ' + origin.origin);
});
