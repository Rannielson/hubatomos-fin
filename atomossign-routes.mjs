import { appDocument, escape as e } from './ui.mjs';
import {acceptNative,nativeAppearances,nativeConsent,nativeParty,nativeRequest,nativeSession,sendNativeCode,verifiedNative,verifyNativeCode} from './atomossign.mjs';

const sessionName='atomossign';
export function signingPage(path,{party,verified=false,hash='',message='',error=false,codeSent=false}={}) {
  let contents;
  if (!party) {
    contents='<h1>Link indisponível</h1><p>Peça um novo convite a quem enviou o contrato.</p>';
  } else if (verified) {
    contents=`<h1>Renovação ÁtomosChat</h1><p class="sign-role">${e(party.role)} · ${e(party.name)}</p>`;
    if (party.status==='completed') contents+='<a class="app-button primary" href="'+e(path)+'/final">Baixar contrato assinado</a>';
    else if (party.accepted_at) contents+='<p class="sign-feedback" role="status">Seu aceite foi registrado. Volte a este link para acompanhar a conclusão.</p>';
    else contents+=`<p>Abra o PDF e confira as condições da renovação antes de assinar.</p>
      <a class="app-button" href="${e(path)}/original" target="_blank" rel="noopener">Abrir contrato em PDF</a>
      <form action="${e(path)}" method="post" class="app-form">
        <input type="hidden" name="sha256" value="${e(hash)}">
        <fieldset class="sign-appearances"><legend>Aparência da assinatura</legend>
          ${Object.entries(nativeAppearances).map(([key,[label]],i)=>`<label class="sign-appearance">
            <input type="radio" name="appearance" value="${e(key)}"${i===0?' checked':''}>
            <span><strong class="sign-font-${e(key)}">${e(party.name)}</strong><small>${e(label)}</small></span>
          </label>`).join('')}</fieldset>
        <label class="check-choice"><input type="checkbox" name="agree" value="yes" required>${e(nativeConsent)}</label>
        <button class="app-button primary" name="action" value="accept">Assinar contrato</button>
      </form>`;
  } else {
    contents=`<h1>Confirme seu acesso</h1><p>Use o código enviado ao e-mail que recebeu o convite para revisar e assinar a renovação.</p>
      <form action="${e(path)}" method="post" class="app-form">
        ${codeSent?'<label>Código de 6 dígitos<input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><button class="app-button primary" name="action" value="verify">Confirmar código</button>':''}
        <button class="app-button ${codeSent?'':'primary'}" name="action" value="code" formnovalidate>${codeSent?'Reenviar código':'Enviar código por e-mail'}</button>
      </form>`;
  }
  return appDocument('ÁtomosSign',`<main class="sign-page"><div class="sign-shell">
    <header class="sign-header"><div class="brand"><span class="brand-mark"><img src="/atomos-logo.png" alt="" width="23" height="24"></span><strong>ÁtomosSign</strong></div>
    <button type="button" id="theme" class="icon-button" aria-label="Alternar tema"><span aria-hidden="true">◐</span></button></header>
    <article class="app-panel sign-card">${message?`<p class="sign-feedback${error?' sign-error':''}" role="${error?'alert':'status'}">${e(message)}</p>`:''}${contents}</article>
  </div></main>`);
}

export function signingRoutes(db,settings,{send,redirect,readForm}) {
  return async (req,res,path)=>{
    const verification=path.match(/^\/assinar\/verificar\/([0-9a-f-]{36}\.[0-9a-f]{64})$/);
    if (verification) {
      if (req.method!=='GET') return send(res,405,'Método inválido','text/plain; charset=utf-8');
      const sealed=verifiedNative(db,verification[1]);
      const result=sealed?`<h1>Selo verificado</h1><p>Compare o SHA-256 abaixo com o do PDF que você recebeu.</p>
        <p><strong>SHA-256 do PDF</strong><br><code>${e(sealed.sealed_sha256)}</code></p>
        <p><strong>Impressão digital do certificado</strong><br><code>${e(sealed.certificate_sha256)}</code></p>`
        :'<h1>Documento indisponível</h1><p>Confira o QR no PDF final.</p>';
      return send(res,sealed?200:404,appDocument('Verificação ÁtomosSign',`<main class="sign-page"><div class="sign-shell"><article class="app-panel sign-card">${result}</article></div></main>`));
    }
    const route=path.match(/^\/assinar\/([0-9a-f-]{36}\.[0-9a-f]{64})(?:\/(original|final))?$/);
    if (!route) return false;
    const [,access,file]=route;
    const home='/assinar/'+access;
    let party=settings && nativeParty(db,settings,access);
    if (!party || (party.status!=='completed' && party.expires_at<=Date.now()) ||
        !['pending','completed'].includes(party.status)) return send(res,404,signingPage(home));
    const token=req.headers.cookie?.split(/; */).find(value=>value.startsWith(sessionName+'='))?.slice(sessionName.length+1);
    const verified=nativeSession(party,token);
    const show=(status,message='',error=false)=>send(res,status,signingPage(home,{party,verified,
      hash:party.original_sha256,message,error,codeSent:Boolean(party.otp_sent_at)}));

    if (file) {
      if (req.method!=='GET') return send(res,405,'Método inválido','text/plain; charset=utf-8');
      if (!verified) return send(res,403,signingPage(home,{party,message:'Confirme o código por e-mail para abrir o PDF.'}));
      const filename=file==='original'?'Renovacao.pdf':'Renovacao-assinada.pdf';
      const data=file==='original'?nativeRequest(db,party.signature_id).original_base64
        :party.status==='completed' && db.prepare('SELECT pdf_base64 FROM contract_signed_documents WHERE signature_id=? AND position=1')
          .get(party.signature_id)?.pdf_base64;
      if (!data) return show(404,'O PDF assinado ainda está sendo preparado.');
      res.setHeader('Content-Disposition',(file==='original'?'inline':'attachment')+'; filename="'+filename+'"');
      return send(res,200,Buffer.from(data,'base64'),'application/pdf');
    }
    if (req.method==='GET') return show(200);
    if (req.method!=='POST') return show(405,'Método inválido.',true);
    if (req.headers.origin!==settings.origin) return show(403,'Origem da solicitação inválida.',true);
    const form=await readForm(req);
    switch (form?.get('action')) {
      case 'code':
        if (verified) return redirect(res,home);
        try {
          const sent=await sendNativeCode(db,settings,party);
          party=nativeParty(db,settings,access);
          return show(sent?200:429,sent?'Código enviado.':'Aguarde para solicitar outro código. Há um limite diário por convite.',!sent);
        } catch {return show(503,'Não foi possível enviar o código. Tente novamente.',true);}
      case 'verify': {
        const session=verifyNativeCode(db,settings,party,form.get('code') ?? '');
        if (!session) return show(400,'Código inválido ou expirado. Confira os dígitos ou solicite um novo código.',true);
        res.setHeader('Set-Cookie',sessionName+'='+session+'; Path='+home+'; Max-Age=1800; HttpOnly; Secure; SameSite=Lax');
        return redirect(res,home);
      }
      case 'accept':
        if (!acceptNative(db,party,token,form.get('agree'),form.get('sha256'),form.get('appearance'))) {
          return show(400,'Confirme o acesso e o aceite para assinar esta versão.',true);
        }
        return redirect(res,home);
      default: return show(400,'Escolha uma ação para continuar.',true);
    }
  };
}
