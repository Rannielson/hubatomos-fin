import { appDocument,escape as e } from './ui.mjs';

const money=new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'});

export function boletoPixPage(data,message='Este link está indisponível.') {
  const payment=data?.payment;
  return appDocument('Pix Copia e Cola',`<link rel="stylesheet" href="/boleto-pix.css">
    <main class="boleto-pix-page">
      <section class="app-panel boleto-pix-card">
        <header><span class="boleto-pix-brand"><img src="/atomos-logo.png" alt="" width="28" height="28"> Grupo <strong>Átomos</strong></span></header>
        <div class="boleto-pix-body">
          <h1>Pix Copia e Cola</h1>
          ${payment?`<dl class="boleto-pix-facts">
            <div><dt>Valor do boleto</dt><dd>${e(money.format(payment.value))}</dd></div>
            <div><dt>Vencimento</dt><dd>${e(payment.dueDate.split('-').reverse().join('/'))}</dd></div>
          </dl>`:''}
          ${data?.payload?`<p>Copie o código e cole na opção Pix Copia e Cola no aplicativo do seu banco.</p>
            <div class="webhook-field boleto-pix-code">
              <label for="boleto-pix-code">Código Pix</label>
              <input id="boleto-pix-code" type="text" readonly spellcheck="false" autocomplete="off" value="${e(data.payload)}">
              <button class="app-button app-primary" type="button" data-copy-field aria-live="polite">Copiar código Pix</button>
            </div>`:`<p>${e(message)}</p>`}
          ${data?.link?`<a class="app-button" href="${e(data.link)}" rel="noreferrer">Consultar boleto</a>`:''}
        </div>
      </section>
    </main>`);
}
