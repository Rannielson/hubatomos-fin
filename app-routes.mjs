import { fiscalPath,fiscalKeyPattern,fiscalDownloadDisposition,fiscalNotes,fiscalPending,fiscalRules,manualFiscalDraft,queueManualFiscal,registerFiscalNote,saveFiscalRule } from './fiscal.mjs';
import { startFiscalWorker } from './fiscal-worker.mjs';
import { lookupContractAddress } from './contract-address.mjs';
import { bindingPage, clientsPage, closingBatchPanel, closingPage, commercialReviewPage, customerBoletoPage, asaasRegistrationPage, contractSignaturePage, customerPage, dashboardChargeDetails, dashboardMetricsDetail, dashboardPage, cashDayDetails, financePage, fiscalPage, integrationsPage } from './app-ui.mjs';
import { attachExpenseFiles,cashFlow,dashboardPayableMetrics,dashboardPayables,expenseFiles,financeCenters,FinanceInputError,incomeStatement,manageExpense,payable,readAttachmentForm,refreshFinanceReceipts,validPeriod } from './finance.mjs';
import { amountCents, bindGestao, currentPeriod, customerDetail, customersList, dashboardChargeFilters, dashboardChargesOn, dashboardMetricCharges, dashboardMetrics, dateOnly, digits, documentNumber, financialId, getDashboard, previousPeriod, productBillingPayer } from './portfolio.mjs';
import { asaas } from './providers.mjs';
import { trackPaymentLookups } from './payment-observations.mjs';
import { activationEvent,activationPath,generateWebhook,retryActivation,webhookSettings } from './activation-webhook.mjs';
import { startActivationWorker,startDueDate } from './activation-start.mjs';
import { contractForSignature,currentSignature,requestSignature,signatureCompany,signatureDocuments } from './docuseal.mjs';
import { officialFields, renderOfficialContract } from './official-contract.mjs';
import { changeCustomerFinancialSituation,changeCustomerSituation,customerFilters,matchesCustomerFilter } from './customer-situation.mjs';
import { customerProfile } from './customer-profile.mjs';
import { registrationCheck, registrationFields, registrationOrigins, registrationSources, saveAsaasRegistration } from './asaas-client.mjs';
import { editCustomer, profileBoletoFields, stageProfileBoleto } from './customer-ops.mjs';
import { closingPlan, issueConfiguration, payerFor, refreshClosing, reviewTermsList } from './closing.mjs';
import { closingReview, payerCandidates, resolveClosingReview } from './closing-review.mjs';
import { closingBatchFor,queueClosingBatch,startClosingWorker } from './closing-queue.mjs';
import {isNativeRenewal,nativeParties,nativeRequest,prepareNative,sendNativeInvites} from './atomossign.mjs';
import { asaasChargeLink,chargeEmail,chargeFilters,chargeMail,charges,editableCharge,editCharge,sendChargeEmail } from './charges.mjs';
import { boletoBatchPage,chargesPage,collectionRulePage } from './app-ui.mjs';
import { boletoBatch,confirmBoletoBatch,latestBoletoBatch,prepareBoletoBatch,startBoletoBatchWorker } from './boleto-batch.mjs';

import { collectionOverview,collectionProfiles,collectionRulePath,customerCollectionProfiles,saveCollectionRule,startCollectionRule } from './collection-rule.mjs';

const normalize = value => value.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const match = (name,document,query) => {
  if (!query) return true;
  const queryDigits = digits(query);
  if (queryDigits && /^[\d.-/\s]+$/.test(query)) return Boolean(document?.includes(queryDigits));
  const needle = normalize(query);
  return Boolean(needle && normalize(name).includes(needle));
};

export function appRoutes(db,{send,redirect,readForm,origin,signatures,nativeSign}) {
  const demo = process.env.DEMO_MODE==='1';
  const environment = demo ? 'sandbox' : process.env.ASAAS_ENVIRONMENT || 'production';
  const account = financialId(environment,demo ? 'demonstracao' : undefined);
  const provider = issueConfiguration(demo,environment);
  const readClient = !demo && process.env.ASAAS_READ_TOKEN && asaas(process.env.ASAAS_READ_TOKEN,environment);
  const balanceClient = trackPaymentLookups(db,account,readClient);
  const fiscalEnabled=startFiscalWorker(db,{account,provider:balanceClient,demo});
  let financeRefresh;
  const mail=demo ? null : chargeMail();
  const canSendBoletoBatch=demo || (process.env.BOLETO_BATCH_SEND_ENABLED==='1' && Boolean(mail && balanceClient));
  if (!demo && canSendBoletoBatch) startBoletoBatchWorker(db,account,balanceClient,mail);
  const collectionAvailable=demo || Boolean(mail && balanceClient);
  if (!demo && collectionAvailable) startCollectionRule(db,account,balanceClient,mail);
  const refresh=()=>financeRefresh ??= refreshFinanceReceipts(db,account,environment,readClient).finally(()=>{financeRefresh=null;});
  if (balanceClient) {
    const reconcile=()=>refresh().catch(error=>console.warn('Conciliação Asaas:',error.message));
    setTimeout(reconcile,6000).unref();
    setInterval(reconcile,30*60*1000).unref();
  }
  const activationOrigin = demo ? origin : process.env.ATOMOS_CHAT_WEBHOOK_ORIGIN || origin;
  startClosingWorker(db,account,provider);
  startActivationWorker(db,{account,provider,demo});
  const isWorkspace = path => path==='/carteira' || path==='/carteira/saldo' || path==='/carteira/cobrancas-do-dia' || path==='/carteira/detalhe-resumo' || path==='/clientes' || path.startsWith('/clientes/') || path==='/financeiro' || path.startsWith('/financeiro/') || path==='/integracoes' || path==='/cobrancas' || path.startsWith('/cobrancas/');

  return async function route(req,res,{path,params,user}) {
    if (!isWorkspace(path)) return false;
    if (!user) return redirect(res,'/login');
    if (req.method==='POST' && req.headers.origin!==origin) {
      return send(res,403,'Origem da solicitação inválida.','text/plain; charset=utf-8');
    }
    const ctx = {user,demo,period:currentPeriod()};
    if (path===collectionRulePath) {
      let error;
      if (req.method==='POST') {
        const form=await readForm(req);
        try {
          const saved=saveCollectionRule(db,{account,form,available:collectionAvailable});
          return redirect(res,path+'?salvo='+saved);
        } catch (cause) {
          if (!(cause instanceof FinanceInputError)) throw cause;
          error=cause.message;
        }
      } else if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      return send(res,error?400:200,collectionRulePage(ctx,{
        ...collectionOverview(db,account,new Date(),demo),available:collectionAvailable,saved:params.get('salvo'),error,
      }));
    }
    const boletoBatchId=path.match(/^\/cobrancas\/envios\/([a-f0-9-]{36})$/)?.[1];
    if (boletoBatchId) {
      const batch=boletoBatch(db,account,user.id,boletoBatchId);
      if (!batch) return send(res,404,'Lote indisponível.','text/plain; charset=utf-8');
      if (req.method==='GET') return send(res,200,boletoBatchPage(ctx,{batch,canSend:canSendBoletoBatch}));
      if (req.method!=='POST') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      if (!canSendBoletoBatch) return send(res,403,boletoBatchPage(ctx,{batch,canSend:false}));
      try { confirmBoletoBatch(db,{account,userId:user.id,id:boletoBatchId,demo}); }
      catch (cause) {
        if (!(cause instanceof FinanceInputError)) throw cause;
        return send(res,400,boletoBatchPage(ctx,{batch,canSend:true,error:cause.message}));
      }
      return redirect(res,path);
    }
    if (path==='/cobrancas' || path.startsWith('/cobrancas/')) {
      const id=path==='/cobrancas' ? null : path.match(/^\/cobrancas\/([a-z0-9_]{1,120})$/i)?.[1];
      const detail=id ? charges(db,account,id)[0] : null;
      if (path!=='/cobrancas' && !detail) return send(res,404,'Cobrança indisponível.','text/plain; charset=utf-8');
      const email=detail ? chargeEmail(db,account,detail) : '';
      let error,draft,form;
      const fiscalMode=detail && params.get('emitir')==='1';
      const getDraft=async()=>{
        if (!fiscalEnabled && !demo) throw new FinanceInputError('A emissão pela SEFIN está indisponível.');
        const remote=demo
          ? {id:detail.external_id,customer:detail.external_payer_id,status:detail.status,value:detail.amount_cents/100,
            paymentDate:detail.paid_date,description:detail.description}
          : await balanceClient.payment(detail.external_id).catch(()=>null);
        return manualFiscalDraft(db,account,detail,remote);
      };
      const filters={todas:null,abertas:['PENDING','AWAITING_RISK_ANALYSIS'],vencidas:['OVERDUE'],pagas:['RECEIVED','RECEIVED_IN_CASH','CONFIRMED']};
      const advanced=chargeFilters(params);
      const filter=!advanced.current.has('situacao') && Object.hasOwn(filters,params.get('f')) ? params.get('f') : 'todas';
      const query=(params.get('q') ?? '').trim().slice(0,120);
      const rows=detail ? [] : charges(db,account).filter(row=>advanced.matches(row) && (!filters[filter] || filters[filter].includes(row.status)) &&
        (!query || match(row.customer_name,row.document,query) || String(row.description ?? '').toLowerCase().includes(query.toLowerCase()) ||
          row.external_id.includes(query) || row.external_payer_id===query));
      if (req.method==='POST') {
        form=await readForm(req,detail?8192:131072);
        const action=form?.get('action');
        try {
          if (!detail && action==='revisar-lote') {
            const selected=new Set(form.getAll('boleto'));
            const all=form.get('modo')==='todos';
            const batchId=prepareBoletoBatch(db,{account,userId:user.id,demo,listUrl:path+'?'+params.toString(),rows:
              rows.filter(row=>editableCharge(row) && (all ? !selected.has(row.external_id) : selected.has(row.external_id)))});
            return redirect(res,'/cobrancas/envios/'+batchId);
          }
          if (!detail && action==='sync') await refresh();
          else if (detail && action==='editar') await editCharge(db,account,detail,provider,form);
          else if (detail && action==='emitir-nf') {
            draft=await getDraft();
            queueManualFiscal(db,{account,row:detail,draft,userId:user.id,form});
          }
          else if (detail && ['enviar-boleto','enviar-nf'].includes(action) && email && form.get('email')===email) {
            if (action==='enviar-nf' && detail.access_key && db.prepare(
              "SELECT 1 FROM fiscal_deliveries WHERE access_key=? AND state IN ('pending','sending','review')"
            ).get(detail.access_key)) {
              throw new FinanceInputError('O envio da nota está na fila automática ou aguarda conferência.');
            }
            await sendChargeEmail(db,account,detail,action,email,mail,balanceClient);
          } else throw new FinanceInputError('Ação indisponível para esta cobrança.');
          return redirect(res,path+'?salvo='+encodeURIComponent(action));
        } catch (cause) {
          error=cause instanceof FinanceInputError ? cause.message : 'O serviço externo não confirmou a operação. Confira o estado antes de tentar novamente.';
        }
      } else if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      else if (fiscalMode) {
        try { draft=await getDraft(); }
        catch (cause) { if (!(cause instanceof FinanceInputError)) throw cause; error=cause.message; }
      }
      const pages=Math.max(1,Math.ceil(rows.length/30));
      const page=Math.min(pages,Math.max(1,parseInt(params.get('pagina'),10)||1));
      const synced=db.prepare('SELECT completed_at FROM sync_runs WHERE source=?').get(account);
      return send(res,error?400:200,chargesPage(ctx,{detail,rows:rows.slice((page-1)*30,page*30),count:rows.length,page,pages,filter,query,
        error,advanced,email,batchEligible:rows.filter(editableCharge).length,lastBatch:detail?null:latestBoletoBatch(db,account,user.id),saved:params.get('salvo'),sync:!!balanceClient,synced:synced?.completed_at,canEdit:!!provider?.updatePayment,canMail:!!mail,
        asaasChargeLink,canIssue:fiscalEnabled || demo,draft,form}));
    }
    if (path===fiscalPath || path.startsWith(fiscalPath+'/')) {
      const tail=path.slice(fiscalPath.length+1).split('/');
      const plain=(code,message)=>send(res,code,message,'text/plain; charset=utf-8');
      if (path!==fiscalPath) {
        const [key,format]=tail;
        if (req.method!=='GET' || tail.length!==2 || !fiscalKeyPattern.test(key) || !['pdf','xml'].includes(format)) {
          return plain(404,'Documento fiscal indisponível.');
        }
        const note=db.prepare(`
          SELECT n.xml_base64,n.pdf_base64,n.competence,c.name AS customer_name
          FROM fiscal_notes n JOIN payments p ON p.id=n.payment_id JOIN customers c ON c.id=p.customer_id
          WHERE n.access_key=? AND n.financial_account_id=?
        `).get(key,account);
        const content=note?.[format+'_base64'];
        if (!content) return plain(404,'Arquivo indisponível.');
        res.setHeader('Content-Disposition',fiscalDownloadDisposition(note.customer_name,note.competence,format));
        return send(res,200,Buffer.from(content,'base64'),format==='pdf'?'application/pdf':'application/xml');
      }
      let error,payment=params.get('cobranca')?.slice(0,80) ?? '';
      if (req.method==='POST') {
        try {
          const form=await readAttachmentForm(req);
          payment=String(form.get('payment') ?? '').trim().slice(0,80);
          const xml=form.get('xml'),pdf=form.get('pdf');
          if (!(xml instanceof File) || !xml.size) throw new FinanceInputError('Selecione o XML autorizado da nota.');
          registerFiscalNote(db,{account,externalId:payment,xml:Buffer.from(await xml.arrayBuffer()),
            pdf:pdf instanceof File && pdf.size ? Buffer.from(await pdf.arrayBuffer()) : null,origin:demo?'demo':'imported'});
          return redirect(res,fiscalPath+'?salvo=1');
        } catch (cause) {
          if (!(cause instanceof FinanceInputError)) throw cause;
          error=cause.message;
        }
      } else if (req.method!=='GET') return plain(405,'Método não permitido.');
      const query=(params.get('q') ?? '').trim().slice(0,120);
      const rows=fiscalNotes(db,account).filter(row=>!query || match(row.customer_name,null,query) ||
        [row.number,row.access_key,row.external_id,row.competence].some(value=>value.includes(query)));
      return send(res,error?400:200,fiscalPage(ctx,{rows,query,payment,error,pending:fiscalPending(db,account),
        fiscalEnabled,saved:params.get('salvo')==='1',showImport:params.has('importar')}));
    }
    if (path==='/financeiro/fluxo-diario') {
      const plain=(code,message)=>send(res,code,message,'text/plain; charset=utf-8');
      if (req.method!=='GET') return plain(405,'Método não permitido.');
      const date=dateOnly(params.get('data'));
      const period=date?.slice(0,7);
      if (!validPeriod(period)) return plain(400,'Informe uma data válida.');
      const key=params.get('centro');
      const center=key ? financeCenters(db,account).find(item=>item.id===key) : undefined;
      if (key && !center) return plain(404,'Centro de custo indisponível.');
      const {details}=cashFlow(db,account,period,undefined,center,date);
      return send(res,200,cashDayDetails(details));
    }
    if (path==='/financeiro' || path.startsWith('/financeiro/despesas/')) {
      const selectedMonth = params.get('mes');
      const period = validPeriod(selectedMonth) ? selectedMonth : ctx.period;
      const view = ['pagar','receber','dre'].includes(params.get('visao')) ? params.get('visao') : 'caixa';
      const range = [3,6,12].includes(Number(params.get('comparar'))) ? Number(params.get('comparar')) : 6;
      const subroute = path.match(/^\/financeiro\/despesas\/([a-f0-9-]{36})(?:\/(anexos|[a-f0-9-]{36}))?$/);
      const showAccounts = view==='pagar' || Boolean(subroute);
      const detail = subroute && payable(db,account,subroute[1]);
      if (path!=='/financeiro' && !detail) return send(res,404,'Despesa indisponível.','text/plain; charset=utf-8');
      const back = '/financeiro?visao=pagar&mes='+encodeURIComponent(period);
      const detailUrl = id => '/financeiro/despesas/'+encodeURIComponent(id)+'?mes='+encodeURIComponent(period);
      const listBack=new URLSearchParams({visao:'pagar',mes:period});
      for (const key of ['centro','f','q']) if (params.get(key)) listBack.set(key,params.get(key));
      let error,form;
      if (req.method==='POST') {
        try {
          if (subroute?.[2]==='anexos') {
            await attachExpenseFiles(db,req,detail.id,user.id);
            return redirect(res,detailUrl(detail.id)+'&salvo=1');
          }
          if (subroute?.[2]) return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
          form = await readForm(req);
          if (!form) throw new FinanceInputError('Formulário inválido.');
          if (!detail && form.get('action')==='refresh') {
            await refresh();
            return redirect(res,'/financeiro?visao=receber&mes='+encodeURIComponent(period)+'&salvo=1');
          }
          if (detail && (!['edit','paid','reopen'].includes(form.get('action')) || form.get('id')!==detail.id)) {
            throw new FinanceInputError('Operação inválida.');
          }
          if (!showAccounts && form.get('action')==='paid') throw new FinanceInputError('Abra Contas a pagar para liquidar a despesa.');
          const id = manageExpense(db,{account,environment,userId:user.id,form});
          if (!detail && showAccounts && form.get('action')==='paid') {
            return redirect(res,'/financeiro?'+listBack+'&salvo=1');
          }
          return redirect(res,(id ? detailUrl(id) : back)+'&salvo=1');
        } catch (err) {
          if (!(err instanceof FinanceInputError)) throw err;
          error=err.message;
        }
      } else if (req.method==='GET' && subroute?.[2] && subroute[2]!=='anexos') {
        const file = db.prepare('SELECT * FROM payable_files WHERE payable_id=? AND id=?').get(detail.id,subroute[2]);
        if (!file) return send(res,404,'Arquivo indisponível.','text/plain; charset=utf-8');
        const name = encodeURIComponent(file.name.toWellFormed()).replace(/['()]/g,character=>'%'+character.charCodeAt(0).toString(16));
        res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+name);
        return send(res,200,Buffer.from(file.content_base64,'base64'),'application/octet-stream');
      } else if (req.method!=='GET' || subroute?.[2]) {
        return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      }
      const centers=financeCenters(db,account);
      const center=centers.find(item=>item.id===params.get('centro'));
      const selectedView=showAccounts ? 'pagar' : view;
      return send(res,error?400:200,financePage({...ctx,period},{view:selectedView,range,centers,center,detail,form,error,canRefresh:Boolean(balanceClient),
        saved:params.get('salvo')==='1',
        paymentExpense:!detail && showAccounts && form?.get('action')==='paid' ? payable(db,account,form.get('id')) : null,
        files:detail ? expenseFiles(db,detail.id) : [],
        flow:selectedView==='dre'?null:cashFlow(db,account,period,undefined,center),
        statement:selectedView==='dre'?incomeStatement(db,account,period,range,center):null,
        filter:['vencidas','abertas','pagas'].includes(params.get('f')) ? params.get('f') : '',
        query:(params.get('q') ?? '').trim().slice(0,120),
      }));
    }
    if (path==='/carteira/saldo') {
      const json = (status,value) => send(res,status,JSON.stringify(value),'application/json; charset=utf-8');
      if (req.method!=='GET') return json(405,{error:'Método não permitido.'});
      try {
        const cents = demo ? 123456 : amountCents(await balanceClient?.balance?.());
        if (Number.isSafeInteger(cents)) return json(200,{cents});
      } catch {
        return json(502,{error:'Saldo indisponível no Asaas.'});
      }
      return json(503,{error:'Saldo indisponível no Asaas.'});
    }
    if (path==='/carteira/cobrancas-do-dia') {
      if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      const date = params.get('data') ?? '';
      const parsed = new Date(date+'T00:00:00Z');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0,10)!==date) {
        return send(res,400,'Informe uma data válida.','text/plain; charset=utf-8');
      }
      return send(res,200,dashboardChargeDetails(dashboardChargesOn(db,account,date)));
    }
    if (path==='/carteira/detalhe-resumo') {
      if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      const period=params.get('mes'), kind=params.get('tipo');
      const expenses=dashboardPayableMetrics.includes(kind);
      if (!validPeriod(period) || (!expenses && !dashboardMetrics.includes(kind))) {
        return send(res,400,'Resumo inválido.','text/plain; charset=utf-8');
      }
      const filters=expenses ? null : dashboardChargeFilters(params,period);
      if (filters?.error) return send(res,400,filters.error,'text/plain; charset=utf-8');
      const rows=expenses ? dashboardPayables(db,account,period).rows.filter(row=>kind==='payable-total' || row.metric===kind)
        : dashboardMetricCharges(db,account,period,kind,filters);
      return send(res,200,dashboardMetricsDetail({rows,period,kind,expenses,basis:filters?.basis}));
    }
    if (req.method==='GET' && path==='/carteira') {
      const previous = params.get('mes') === 'anterior';
      const period = previous ? previousPeriod(ctx.period) : ctx.period;
      const chargeFilters=dashboardChargeFilters(params,period);
      return send(res,chargeFilters.error?400:200,dashboardPage({...ctx,period,previous,chargeFilters},{
        ...getDashboard(db,period,account,chargeFilters),payables:dashboardPayables(db,account,period),flow:cashFlow(db,account,period),
      }));
    }

    if (req.method==='GET' && path==='/clientes') {
      const requestedFilter = params.get('f');
      const filter = Object.hasOwn(customerFilters,requestedFilter) ? requestedFilter : 'ativos';
      const query = (params.get('q') ?? '').trim().slice(0,100);
      const profile=filter!=='reconciliar' && Object.hasOwn(collectionProfiles,params.get('perfil')) ? params.get('perfil') : '';
      const pending = db.prepare(`
        SELECT * FROM customer_sources WHERE source='atomos_gestao' AND source_status='active' AND customer_id IS NULL ORDER BY lower(display_name)
      `).all();
      const matched = filter==='reconciliar'
        ? pending.filter(row=>match(row.display_name,null,query))
        : customersList(db,account).filter(row=>matchesCustomerFilter(row,filter) && match(row.name,row.document,query));
      const classified=profile ? customerCollectionProfiles(db,account,matched.map(row=>row.id)) : null;
      const selected=classified ? matched.filter(row=>classified.get(row.id)===profile) : matched;
      const pageSize = 20;
      const pages = Math.max(1,Math.ceil(selected.length/pageSize));
      const index = Math.min(pages,Math.max(1,Number.parseInt(params.get('p') || '1',10) || 1));
      const rows=selected.slice((index-1)*pageSize,index*pageSize);
      const profiles=classified ?? (filter==='reconciliar' ? new Map() : customerCollectionProfiles(db,account,rows.map(row=>row.id)));
      return send(res,200,clientsPage(ctx,{rows,filter,profile,query,pending:pending.length,total:selected.length,index,pages,profiles}));
    }

    if (path==='/clientes/cadastrar-asaas') {
      const form = req.method==='POST' ? await readForm(req) : null;
      if (req.method==='POST' && !form) return send(res,400,'Formulário inválido.','text/plain; charset=utf-8');
      if (!['GET','POST'].includes(req.method)) return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      const requested = form?.get('source') ?? params.get('origem');
      const source = Object.hasOwn(registrationSources,requested) ? requested : 'atomos_chat';
      const query = (params.get('q') ?? '').trim().slice(0,100);
      const selected = form?.get('originId') ?? params.get('cliente');
      let rows = [], origin, fields, checked, error;
      try {
        if (query || selected) rows = await registrationOrigins(db,source,demo);
        if (selected) {
          origin = rows.find(row=>row.id===selected);
          if (!origin) throw new Error('O cliente não foi encontrado na origem selecionada.');
          fields = registrationFields(origin,form);
        }
        if (form) {
          const action = form.get('action');
          if (!origin) throw new Error('Selecione um cliente de origem.');
          if (action==='review') {
            const document = documentNumber(fields.cpfCnpj);
            if (!document || !fields.name) throw new Error('Informe o nome e um CPF/CNPJ válido.');
            if (origin.document && origin.document!==document) throw new Error('O CPF/CNPJ precisa corresponder ao cadastro de origem.');
            checked = await registrationCheck(db,{source,origin,document,account,provider,demo});
          } else if (['create','link'].includes(action)) {
            const id = await saveAsaasRegistration(db,{source,origin,fields,account,provider,demo,action,payerId:form.get('payer')});
            return redirect(res,'/clientes/'+encodeURIComponent(id)+'?salvo=asaas');
          } else if (action!=='edit') {
            throw new Error('Operação inválida.');
          }
        }
      } catch (err) { error = publicError(err); }
      const results = rows.filter(row=>match(row.name,row.document,query)).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR')).slice(0,20);
      return send(res,error?400:200,asaasRegistrationPage(ctx,{source,query,results,origin,fields,checked,error}));
    }

    if (path.startsWith('/clientes/vinculos/')) {
      const id = decodeURIComponent(path.slice('/clientes/vinculos/'.length));
      const source = db.prepare(`SELECT * FROM customer_sources WHERE source='atomos_gestao' AND external_id=? AND customer_id IS NULL`).get(id);
      if (!source) return send(res,404,'Vínculo indisponível.','text/plain; charset=utf-8');
      const query = (params.get('q') ?? '').trim().slice(0,100);
      const candidates = db.prepare('SELECT * FROM customers ORDER BY lower(name)').all();
      const matches = candidates.filter(row=>query ? match(row.name,row.document,query) : normalize(row.name)===normalize(source.display_name)).slice(0,15);
      let error;
      if (req.method==='POST') {
        const form = await readForm(req);
        if (!form) return send(res,400,'Formulário inválido.','text/plain; charset=utf-8');
        try {
          const customer = bindGestao(db,id,form.get('customer'),form.get('document'));
          return redirect(res,'/clientes/'+encodeURIComponent(customer)+'?salvo=vinculo');
        } catch (err) { error = publicError(err); }
      }
      return send(res,error?400:200,bindingPage(ctx,{source,matches,query,error}));
    }

    if (req.method==='POST' && ['/clientes/situacao','/clientes/situacao-financeira'].includes(path)) {
      const form = await readForm(req);
      try {
        if (path==='/clientes/situacao-financeira') changeCustomerFinancialSituation(db,account,form,user.id);
        else changeCustomerSituation(db,form,user.id);
      } catch (err) {
        return send(res,400,publicError(err),'text/plain; charset=utf-8');
      }
      const search = new URLSearchParams();
      for (const name of ['f','q','p','perfil']) if (params.has(name)) search.set(name,params.get(name));
      return redirect(res,'/clientes'+(search.size ? '?'+search : ''));
    }

    const addressPath = path.match(/^\/clientes\/([^/]+)\/contratos\/([^/]+)\/assinatura\/endereco$/);
    if (addressPath && req.method==='GET') {
      const contract = contractForSignature(db,decodeURIComponent(addressPath[1]),decodeURIComponent(addressPath[2]));
      if (contract?.product_id!=='chat' || !(isNativeRenewal(contract) ? process.env.CONTRACT_RENDER_URL : signatures?.official)) {
        return send(res,404,JSON.stringify({message:'Endereço indisponível para esse contrato.'}),'application/json');
      }
      res.setHeader('Cache-Control','no-store');
      try {
        const address = await lookupContractAddress({cnpj:contract.customer_document,cep:params.get('cep'),demo});
        return send(res,200,JSON.stringify(address),'application/json');
      } catch (error) {
        const message = error.status ? error.message : 'Não foi possível consultar o endereço.';
        return send(res,error.status ?? 503,JSON.stringify({message}),'application/json');
      }
    }

    const signaturePath = path.match(/^\/clientes\/([^/]+)\/contratos\/([^/]+)\/assinatura(?:\/pdf\/(\d+))?$/);
    if (signaturePath) {
      const [,clientId,contractId,position] = signaturePath;
      const contract = contractForSignature(db,decodeURIComponent(clientId),decodeURIComponent(contractId));
      if (!contract) return send(res,404,'Contrato indisponível.','text/plain; charset=utf-8');
      const native = isNativeRenewal(contract);
      const official = contract.product_id==='chat' && Boolean(native ? process.env.CONTRACT_RENDER_URL : signatures?.official);
      if (position) {
        if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
        const file = db.prepare(`
          SELECT d.name,d.pdf_base64 FROM contract_signed_documents d JOIN contract_signatures s ON s.id=d.signature_id
          WHERE s.contract_id=? AND s.status='completed' AND d.position=?
        `).get(contract.id,Number(position));
        if (!file) return send(res,404,'PDF ainda não disponível.','text/plain; charset=utf-8');
        res.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/'/g,'%27'));
        return send(res,200,Buffer.from(file.pdf_base64,'base64'),'application/pdf');
      }
      let error;
      let form;
      if (req.method==='POST') {
        form = await readForm(req);
        try {
          if (form?.get('action')==='preview') {
            if (!official) throw new Error('Modelo oficial indisponível.');
            const pdf = await renderOfficialContract(officialFields(contract,form));
            res.setHeader('Content-Disposition','attachment; filename="previa-contrato-atomoschat.pdf"');
            return send(res,200,pdf,'application/pdf');
          }
          if (native) {
            const id=form?.get('action')==='retry-invites'
              ? currentSignature(db,contract.id)?.id
              : await prepareNative(db,nativeSign,contract,form ?? new URLSearchParams(),user.id);
            try {
              await sendNativeInvites(db,nativeSign,id);
              return redirect(res,path+'?envio=invites');
            } catch {
              return redirect(res,path+'?envio=mail-error');
            }
          }
          const status = await requestSignature(db,signatures,contract,form,user.id);
          return redirect(res,path+'?envio='+status);
        } catch (err) { error = publicError(err); }
      } else if (req.method!=='GET') return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      const current = currentSignature(db,contract.id);
      let templates = [];
      if (!native && signatures && !official && (!current || ['failed','expired','declined'].includes(current.status))) {
        try { templates = await signatures.templates(); }
        catch { error ??= 'Não foi possível carregar os modelos do DocuSeal. Tente novamente.'; }
      }
      const nativeRecord=native && current && nativeRequest(db,current.id);
      return send(res,error?400:200,contractSignaturePage(ctx,{contract,path,current,company:current && signatureCompany(db,current.id),official,templates,form,error,
        native,signatures:native?nativeSign:signatures,canPreview:official,
        nativeParties:nativeRecord?nativeParties(db,current.id):[],nativeExpired:Boolean(nativeRecord && nativeRecord.expires_at<=Date.now()),
        documents:current?.status==='completed' ? signatureDocuments(db,contract.id) : [],sent:params.get('envio')}));
    }

    const profileIssue = path.match(/^\/clientes\/([^/]+)\/emitir-boleto$/);
    if (profileIssue) {
      const id = decodeURIComponent(profileIssue[1]);
      const detail = customerDetail(db,id);
      if (!detail) return send(res,404,'Cliente indisponível.','text/plain; charset=utf-8');
      const form = req.method==='POST' ? await readForm(req) : null;
      if (req.method==='POST' && !form) return send(res,400,'Formulário inválido.','text/plain; charset=utf-8');
      if (!['GET','POST'].includes(req.method)) return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
      let quote,error;
      const source = detail.sources.find(row=>Object.hasOwn(registrationSources,row.source));
      const registrationLink = source && '/clientes/cadastrar-asaas?origem='+encodeURIComponent(source.source)+'&cliente='+encodeURIComponent(source.external_id);
      if (form) {
        try {
          if (!provider) throw new Error('Configure a integração com o Asaas para emitir.');
          const action = form.get('action');
          if (!['review','confirm','edit'].includes(action)) throw new Error('Operação inválida.');
          if (action!=='edit') {
            const fields = profileBoletoFields(db,id,form);
            const payer = payerFor(db,account,id,fields.product.id);
            if (!payer.id) throw new Error(payer.reason);
            if (action==='review') quote = {...fields,productName:detail.products.find(product=>product.id===fields.product.id).name};
            if (action==='confirm') {
              const batch = queueClosingBatch(db,{period:fields.period,account,userId:user.id,provider,
                prepareReceivable:()=>stageProfileBoleto(db,fields)});
              return redirect(res,'/clientes/'+encodeURIComponent(id)+'?lote='+encodeURIComponent(batch)+'#financeiro');
            }
          }
        } catch (err) { error = publicError(err); }
      }
      return send(res,error?400:200,customerBoletoPage(ctx,{customer:detail.customer,products:detail.products,
        form,quote,error,registrationLink,available:Boolean(provider)}));
    }

    if (path.startsWith('/clientes/')) {
      const id = decodeURIComponent(path.slice('/clientes/'.length));
      let detail = customerDetail(db,id);
      if (!detail) return send(res,404,'Cliente indisponível.','text/plain; charset=utf-8');
      const messages = {asaas:'Pagador do Asaas vinculado ao cliente.',vinculo:'Empresa vinculada ao cliente.',terms:'Condições comerciais salvas.',contract:'Histórico contratual atualizado.',
        fiscal:'Regra de emissão fiscal salva.',classify:'Cobrança vinculada ao produto e à natureza.',outside:'Cobrança marcada como fora da carteira.',payer:'Pagador selecionado.',start:'Start incluído no fechamento.'};
      let error;
      if (req.method==='POST') {
        const form = await readForm(req);
        if (!form) return send(res,400,'Formulário inválido.','text/plain; charset=utf-8');
        try {
          if (form.get('action')==='fiscal-rule') {
            saveFiscalRule(db,{account,customerId:id,userId:user.id,form});
            return redirect(res,path+'?salvo=fiscal#notas-fiscais');
          }
          editCustomer(db,id,account,form);
          const action=form.get('action');
          const billing=['classify','outside'].includes(action);
          const history=billing && form.get('returnHistory')==='1'?'&extrato=todos':'';
          return redirect(res,path+'?salvo='+encodeURIComponent(action)+history+(billing?'#financeiro':''));
        } catch (err) { error = publicError(err); }
        detail = customerDetail(db,id);
      }
      detail.financialSituation = db.prepare('SELECT * FROM customer_financial_situations WHERE financial_account_id=? AND customer_id=?')
        .get(account,id) ?? {situation:'unlinked',selection:'auto'};
      detail.signaturesEnabled = Boolean(signatures || nativeSign || process.env.CONTRACT_RENDER_URL);
      const requestedBatch = params.get('lote');
      const recentBatch = requestedBatch && closingBatchFor(db,{account,userId:user.id,id:requestedBatch});
      detail.profileBatch = recentBatch?.individual && recentBatch.rows.some(row=>row.customer_id===id) ? recentBatch : null;
      detail.payments = detail.payments.filter(p=>p.financial_account_id===account);
      detail.payers = detail.payers.filter(p=>p.source_account===account);
      detail.productPayers = detail.products.flatMap(product=>{
        const assigned = productBillingPayer(db,account,product.id);
        return assigned ? [{...assigned,productName:product.name}] : [];
      });
      detail.selectedPayer = db.prepare('SELECT external_payer_id FROM billing_payers WHERE customer_id=? AND financial_account_id=?').get(id,account)?.external_payer_id;
      detail.profile = customerProfile(db,detail.customer,account);
      detail.collectionProfile = customerCollectionProfiles(db,account,[id]).get(id);
      detail.fiscal={notes:fiscalNotes(db,account,id),rules:fiscalRules(db,account,id),enabled:fiscalEnabled};
      return send(res,error?400:200,customerPage(ctx,detail,{message:Object.hasOwn(messages,params.get('salvo'))?messages[params.get('salvo')]:null,error,history:params.get('extrato')==='todos'}));
    }

    if (path==='/integracoes') {
      if (req.method==='POST') {
        const form = await readForm(req);
        if (form?.get('action')==='generate') generateWebhook(db);
        else if (form?.get('action')==='retry' && form.get('id')) retryActivation(db,form.get('id'),account);
        else return send(res,400,'Operação inválida.','text/plain; charset=utf-8');
        return redirect(res,path);
      }
      const events = db.prepare(`
        SELECT e.*,j.next_at,j.batch_id,i.result FROM activation_events e
        LEFT JOIN activation_start_jobs j ON j.event_id=e.id AND j.financial_account_id=?
        LEFT JOIN closing_batch_items i ON i.batch_id=j.batch_id AND i.position=1
        ORDER BY e.received_at DESC LIMIT 50
      `).all(account).map(event=>({...event,due:startDueDate(event.received_at)}));
      return send(res,200,integrationsPage(ctx,{settings:webhookSettings(db),event:activationEvent,endpoint:new URL(activationPath,activationOrigin).href,
        external:activationOrigin.startsWith('https://'),events}));
    }

    if (path==='/financeiro/revisao-comercial') {
      const form = req.method==='POST' ? await readForm(req) : null;
      const all = reviewTermsList(db);
      const query = (params.get('q') ?? '').trim().slice(0,100);
      const selected = form?.get('selected') ?? params.get('produto');
      const editor = all.find(row=>row.id===selected);
      let error;
      if (req.method==='POST') {
        if (!editor || form?.get('action')!=='terms' || form.get('product')!==editor.id) {
          error = 'Produto indisponível para revisão.';
        } else {
          try {
            editCustomer(db,editor.customer_id,account,form);
            const search = new URLSearchParams({q:query,p:params.get('p') || '1',salvo:'1'});
            return redirect(res,path+'?'+search);
          } catch (err) { error = publicError(err); }
        }
      }
      const matches = all.filter(row=>match(row.customer_name,row.document,query) || (query && match(row.name,null,query)));
      const size = 20;
      const pages = Math.max(1,Math.ceil(matches.length/size));
      const index = Math.min(pages,Math.max(1,Number.parseInt(params.get('p') || '1',10) || 1));
      return send(res,error?400:200,commercialReviewPage(ctx,{rows:matches.slice((index-1)*size,index*size),
        count:matches.length,query,editor,error,index,pages,message:params.get('salvo')==='1'?'Condições comerciais salvas.':null}));
    }

    if (path==='/financeiro/fechamento') {
      const requestedBatch = params.get('lote');
      if (req.method==='GET' && params.get('status')==='1') {
        const current = requestedBatch && closingBatchFor(db,{account,userId:user.id,id:requestedBatch,period:ctx.period});
        return current ? send(res,200,closingBatchPanel(current,ctx.demo)) : send(res,404,'Lote indisponível.','text/plain; charset=utf-8');
      }
      let error;
      let confirm = false;
      const key = params.get('revisar');
      const query = (params.get('q') ?? '').trim().slice(0,100);
      let plan = closingPlan(db,ctx.period,account);
      let editor = key ? closingReview(db,plan,account,key) : null;
      if (req.method==='POST') {
        const form = await readForm(req);
        if (!form) return send(res,400,'Formulário inválido.','text/plain; charset=utf-8');
        try {
          if (key) {
            if (!editor) throw new Error('Esta pendência já foi resolvida ou mudou. Confira a lista atualizada.');
            await resolveClosingReview(db,{period:ctx.period,account,provider,review:editor,form});
            return redirect(res,path+'?f=blocked&salvo=1');
          }
          if (form.get('action')==='review') {
            await refreshClosing(db,ctx.period,account,provider);
            confirm = true;
            plan = closingPlan(db,ctx.period,account);
          } else if (['issue','issue-single'].includes(form.get('action'))) {
            const receivableId = form.get('action')==='issue-single' ? form.get('receivable') : undefined;
            const batch = queueClosingBatch(db,{period:ctx.period,account,signature:form.get('signature'),receivableId,userId:user.id,provider});
            return redirect(res,path+'?lote='+encodeURIComponent(batch));
          } else {
            return send(res,400,'Operação inválida.','text/plain; charset=utf-8');
          }
        } catch (err) {
          error = publicError(err);
          plan = closingPlan(db,ctx.period,account);
          editor = key ? closingReview(db,plan,account,key) : null;
        }
      } else if (key && !editor) {
        error = 'Esta pendência já foi resolvida ou mudou. Confira a lista atualizada.';
      }
      if (editor?.kind==='payer') {
        editor = {...editor,query,canRegister:false};
        if (!editor.payers.length || query) {
          try {
            editor.payers = await payerCandidates(db,editor,account,provider,query);
            editor.canRegister = Boolean(provider?.createCustomer && editor.customer.document &&
              !editor.registration && !query && !editor.payers.length);
          } catch {
            error ??= 'Não foi possível consultar os pagadores no Asaas. Tente buscar novamente.';
          }
        }
      }
      const batch = closingBatchFor(db,{account,userId:user.id,id:requestedBatch,period:ctx.period});
      if (req.method==='GET' && requestedBatch && batch?.individual && batch.billing_period===ctx.period && !key) confirm = true;
      const hasActiveBatch = Boolean(db.prepare('SELECT 1 FROM closing_batch_queue WHERE financial_account_id=? AND completed_at IS NULL').get(account));
      const message = confirm && !requestedBatch ? (demo?'Simulação concluída com dados de demonstração.':'Simulação concluída com os boletos conferidos no Asaas.') : null;
      const filter = key ? 'blocked' : ['ready','blocked','issued'].includes(params.get('f')) ? params.get('f') : 'todos';
      const commercial = reviewTermsList(db);
      return send(res,error?400:200,closingPage(ctx,plan,{account,message,error,confirm,available:Boolean(provider),batch,hasActiveBatch,filter,
        editor,commercial,saved:params.get('salvo')==='1'}));
    }
    return send(res,405,'Método não permitido.','text/plain; charset=utf-8');
  };
}

function publicError(error) {
  if (error.code || /^[A-Z_]+$/.test(error.message)) {
    console.error('Falha na carteira:',error.code ?? error.name);
    return 'Não foi possível concluir a operação.';
  }
  return error.message;
}
