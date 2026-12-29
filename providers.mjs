const endpoints = {
  chat: 'https://api.atomoschat.com.br/v1/admin/customer-report',
  gestao: 'https://app.atomosgestao.com.br/api/v1/plataforma/empresas',
  production: 'https://api.asaas.com/v3/',
  sandbox: 'https://api-sandbox.asaas.com/v3/',
};

export class ProviderError extends Error {
  constructor(provider, status, rateResetSeconds) {
    super(provider + ': resposta ' + status);
    this.status = status;
    this.rateResetSeconds = rateResetSeconds;
  }
}

async function request(provider, url, headers, params, body, method=body ? 'POST' : 'GET') {
  const target = new URL(url);
  for (const [key, value] of Object.entries(params ?? {})) target.searchParams.set(key, value);
  const res = await fetch(target, {
    method,
    headers: { Accept: 'application/json', 'User-Agent': 'CarteiraAtomos/1.0', ...headers,
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(14000),
  });
  if (!res.ok) {
    const retryAfter = res.headers.get('retry-after');
    const retrySeconds = /^\d+$/.test(retryAfter ?? '')
      ? Number(retryAfter)
      : Math.ceil((Date.parse(retryAfter ?? '')-Date.now())/1000);
    const reported = res.status===403 ? retrySeconds : Number(res.headers.get('ratelimit-reset')) || retrySeconds;
    throw new ProviderError(provider,res.status,Number.isFinite(reported) && reported>0 ? reported : undefined);
  }
  return res.json();
}

async function paginate(getPage, itemsKey, advance) {
  const results = [];
  for (let index = 0; index < 1000; index++) {
    const page = await getPage(index);
    const rows = page[itemsKey];
    if (!Array.isArray(rows)) throw new Error('Resposta de listagem inválida');
    results.push(...rows);
    if (!advance(page, results.length)) return results;
    if (!rows.length) throw new Error('A paginação retornou uma página vazia');
  }
  throw new Error('Limite de paginação excedido');
}

export function chatCustomers(token) {
  return paginate(
    (index) => request('ÁtomosChat', endpoints.chat, { Authorization: 'Bearer ' + token }, { page: index + 1, page_size: 100 }),
    'items', (page, count) => count < page.total,
  );
}

export function gestaoCustomers(token) {
  return paginate(
    (index) => request('ÁtomosGestão', endpoints.gestao, { Authorization: 'Bearer ' + token }, { pagina: index + 1, tamanhoPagina: 100 }),
    'itens', (page, count) => count < page.total,
  );
}

export function asaas(token, environment) {
  const base = endpoints[environment];
  if (!base || !token) throw new Error('Configure a conta do Asaas');
  const headers = { access_token: token };
  const get = (path, params) => request('Asaas', new URL(path, base), headers, params);
  const list = (path, params) => paginate(
    (index) => get(path, { ...params, limit: 100, offset: index * 100 }),
    'data', (page) => page.hasMore === true,
  );
  return {
    balance: async () => (await get('finance/balance')).balance,
    customers: filters => list('customers', filters),
    customer: id => get('customers/'+encodeURIComponent(id)),
    updateCustomer: (id,body) => request('Asaas',new URL('customers/'+encodeURIComponent(id),base),headers,undefined,body,'PUT'),
    createCustomer: body => request('Asaas', new URL('customers', base), headers, undefined, body),
    payments: (filters) => list('payments', filters),
    payment: (id) => get('payments/' + encodeURIComponent(id)),
    pixQrCode: id => get('payments/' + encodeURIComponent(id) + '/pixQrCode'),
    paymentInvoices: (id) => list('invoices',{payment:id}),
    updatePayment: (id,body) => request('Asaas',new URL('payments/'+encodeURIComponent(id),base),headers,undefined,body,'PUT'),
    create: (body) => request('Asaas', new URL('payments', base), headers, undefined, body),
  };
}
