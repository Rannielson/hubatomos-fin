import { validEmail } from './auth.mjs';
import { chargeEmail,chargeMail,sendChargeEmail } from './charges.mjs';
import { renderDanfse } from './danfse.mjs';
import { parseFiscalXml } from './fiscal.mjs';
import { timestamp } from './portfolio.mjs';

export function startFiscalDelivery(db,account) {
  const mail=chargeMail();
  let busy=false;
  const tick=async()=>{
    if (busy) return;
    busy=true;
    try {
      const row=db.prepare(`
        SELECT n.access_key,n.xml_base64,n.pdf_base64,p.id,p.external_id,p.external_payer_id,p.customer_id,c.name AS customer_name,c.document
        FROM fiscal_deliveries d JOIN fiscal_notes n ON n.access_key=d.access_key
        JOIN payments p ON p.id=n.payment_id JOIN customers c ON c.id=p.customer_id
        WHERE n.financial_account_id=? AND n.origin='sefin' AND d.state='pending' AND d.next_at<=?
        ORDER BY d.next_at LIMIT 1
      `).get(account,timestamp());
      if (!row) return;
      const retry=(detail)=>db.prepare("UPDATE fiscal_deliveries SET detail=?,next_at=? WHERE access_key=? AND state='pending'")
        .run(detail,timestamp()+300_000,row.access_key);
      const xml=Buffer.from(row.xml_base64,'base64');
      const note=parseFiscalXml(xml);
      if (note.key!==row.access_key || note.document!==row.document) {
        retry('O tomador da nota diverge do cadastro da cobrança.');
        return;
      }
      if (!row.pdf_base64) {
        try {
          const pdf=await renderDanfse(xml);
          db.prepare('UPDATE fiscal_notes SET pdf_base64=? WHERE access_key=? AND financial_account_id=? AND pdf_base64 IS NULL')
            .run(pdf.toString('base64'),row.access_key,account);
        } catch {
          retry('PDF pendente. Nova tentativa agendada.');
          return;
        }
      }
      const email=chargeEmail(db,account,row);
      if (!mail || !validEmail(email)) {
        retry('Envio pendente. Confira o e-mail financeiro e o SMTP.');
        return;
      }
      try { await mail.verify(); }
      catch { retry('SMTP indisponível. Nova tentativa agendada.');return; }
      const claimed=db.prepare("UPDATE fiscal_deliveries SET state='sending',recipient=?,detail=NULL WHERE access_key=? AND state='pending'")
        .run(email,row.access_key);
      if (!claimed.changes) return;
      try {
        const receipt=await sendChargeEmail(db,account,row,'enviar-nf',email,mail);
        db.prepare("UPDATE fiscal_deliveries SET state='sent',receipt=? WHERE access_key=? AND state='sending'").run(receipt,row.access_key);
      } catch {
        db.prepare("UPDATE fiscal_deliveries SET state='review',detail=? WHERE access_key=? AND state='sending'")
          .run('Envio não confirmado. Confira o provedor antes de reenviar.',row.access_key);
      }
    } catch (error) { console.warn('Entrega de notas fiscais: '+String(error.code ?? error.name)); }
    finally { busy=false; }
  };
  setInterval(tick,5000).unref();
  void tick();
}
