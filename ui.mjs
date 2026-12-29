const icons = {
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  filter: '<path d="M3 5h18l-7 8v5l-4 2v-7z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19"/>',
  moon: '<path d="M20.9 13.4A9 9 0 0 1 10.6 3.1 9 9 0 1 0 20.9 13.4Z"/>',
  arrow: '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 5v2"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  eyeOff: '<path d="m3 3 18 18M9.7 6.3A11 11 0 0 1 12 6c6.5 0 10 6 10 6a14 14 0 0 1-2.3 2.8M6.2 7.6A15 15 0 0 0 2 12s3.5 6 10 6a11 11 0 0 0 4.1-.8"/>',
  file: '<path d="M6 3h9l4 4v14H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm8 0v5h5M8 12h7m-7 4h7"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2m20 0v-2a4 4 0 0 0-3-4M16 3a4 4 0 0 1 0 8"/><circle cx="9" cy="7" r="4"/>',
  wallet: '<path d="M20 8V5H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V7"/><path d="M21 12h-5a2 2 0 1 0 0 4h5"/><path d="M16 14h.01"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4m8-4v4"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  alert: '<path d="M10.2 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.8 4.2a2 2 0 0 0-3.6 0ZM12 9v4m0 3h.01"/>',
  message: '<path d="M20 14a3 3 0 0 1-3 3H9l-5 4v-4a3 3 0 0 1-2-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3Z"/><path d="M7 9h8m-8 3h5"/>',
  link: '<path d="M10 13a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7L11.6 6.4m2.4 4.6a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.7-1.7"/>',
  edit: '<path d="m14 6 4 4M4 20l4-.8L20 7.3 16.7 4 4.8 15.9 4 20Z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  phone: '<path d="M8 4H5a2 2 0 0 0-2 2 15 15 0 0 0 15 15 2 2 0 0 0 2-2v-3l-4-2-2 2a10 10 0 0 1-6-6l2-2-2-4Z"/>',
};

export function icon(name) {
  return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;
}

export const escape = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export const appName = 'HubÁtomos';
export const appWordmark = '<span>Hub<strong>Átomos</strong></span>';

function layout(title, body, action = '') {
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <title>${title} | ${appName}</title>
  <link rel="icon" href="/atomos-logo.png">
  <link rel="stylesheet" href="/styles.css">
  <script src="/ui.js"></script>
</head>
<body>
  <div class="shell">
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark"><img src="/atomos-logo.png" alt="" width="23" height="24"></div>
        ${appWordmark}
      </div>
      <div class="header-actions">
        ${action}
        <button type="button" id="theme" class="icon-button" aria-label="Alternar tema">
          <span class="light-icon">${icon('moon')}</span>
          <span class="dark-icon">${icon('sun')}</span>
        </button>
      </div>
    </header>
    ${body}
    <footer><span>Átomos Solução e Gestão</span><span>${icon('lock')} Acesso restrito à equipe</span></footer>
  </div>
</body>
</html>`;
}

function demoCard() {
  return `<article class="demo-card" aria-label="Exemplo de cobrança">
    <div class="demo-head">
      <span class="demo-icon">${icon('file')}</span>
      <div><h3>Mensalidade</h3><p>Estúdio Aurora · ÁtomosChat</p></div>
      <span class="status">Em aberto</span>
    </div>
    <dl><div><dt>Valor</dt><dd>R$ 349,00</dd></div><div><dt>Vencimento</dt><dd>10 dez 2026</dd></div></dl>
  </article>`;
}

export function loginPage({ email = '', error = '' } = {}) {
  return layout('Entrar', `<main class="login-layout">
  <section class="login" aria-labelledby="login-title">
    <div class="login-content">
      <h1 id="login-title">Entrar no HubÁtomos</h1>
      <p class="intro">Use seu e-mail de trabalho para acessar.</p>
      <form method="post" action="/login" id="login-form">
        <div class="form-fields">
          <div>
            <label for="email">E-mail</label>
            <div class="field"><span class="field-icon">${icon('mail')}</span><input type="email" id="email" name="email" placeholder="voce@empresa.com.br" autocomplete="username" maxlength="254" value="${escape(email)}" required></div>
          </div>
          <div>
            <label for="password">Senha</label>
            <div class="field"><span class="field-icon">${icon('lock')}</span><input type="password" id="password" name="password" placeholder="Digite sua senha" autocomplete="current-password" maxlength="128" required ${error ? 'aria-describedby="login-error"' : ''}>
              <button type="button" class="password-button" id="password-toggle" aria-label="Mostrar senha" aria-controls="password" hidden>
                <span class="password-show">${icon('eye')}</span><span class="password-hide">${icon('eyeOff')}</span>
              </button>
            </div>
          </div>
        </div>
        ${error ? `<p id="login-error" class="error" role="alert">${escape(error)}</p>` : ''}
        <button type="submit" class="primary"><span id="submit-label">Entrar</span>${icon('arrow')}</button>
      </form>
      <p class="support">Precisa de acesso? Fale com o administrador.</p>
    </div>
  </section>
  <aside class="showcase" aria-labelledby="showcase-title">
    <div class="showcase-content">
      <div class="showcase-caption">Demonstração</div>
      <h2 id="showcase-title">Clientes, contratos<br> e cobranças.</h2>
      <p>Acompanhe o que cada cliente contratou e quais cobranças vencem no mês.</p>
      ${demoCard()}
    </div>
  </aside>
</main>`);
}

export function calendarPanel({id='',label='',range=false}={}) {
  return `<section class="charge-calendar" id="${id}" data-range-calendar ${range
    ? `aria-labelledby="${label}" hidden`
    : 'popover role="dialog" aria-label="Calendário"'}>
    <div class="charge-calendar-nav">
      <button type="button" class="icon-button charge-month-prev" data-month-step="-1" aria-label="Mês anterior">${icon('chevron')}</button>
      <p role="status" data-range-instruction></p>
      <button type="button" class="icon-button" data-month-step="1" aria-label="Próximo mês">${icon('chevron')}</button>
    </div>
    <div class="charge-calendar-months" data-range-months></div>
    <div class="charge-calendar-foot">
      <button class="app-button" type="button" data-range-clear>${range?'Limpar período':'Limpar'}</button>
      <button class="app-button" type="button" data-range-close>Concluir</button>
    </div>
  </section>`;
}

export function appDocument(title, body) {
  return `<!doctype html>
<html lang="pt-BR" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="dark light">
  <title>${title} | ${appName}</title>
  <link rel="icon" href="/atomos-logo.png">
  <link rel="stylesheet" href="/styles.css">
  <link rel="stylesheet" href="/app.css?v=atomossign">
  <link rel="stylesheet" href="/app-motion.css">
  <link rel="stylesheet" href="/calendar.css">
  <script type="module" src="/calendar.js"></script>
  <script src="/ui.js?v=atomossign"></script>
</head>
<body class="app-document">${body}
  <template id="hub-calendar-template">${calendarPanel()}${icon('calendar')}</template>
</body>
</html>`;
}
