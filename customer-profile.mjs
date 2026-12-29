import { digits, documentNumber, timestamp } from './portfolio.mjs';

export function mirrorAsaasPayer(db,account,row) {
  if (!row.id || !row.name) return;
  const document=documentNumber(row.cpfCnpj);
  const linked=document && db.prepare('SELECT id FROM customers WHERE document=?').get(document)?.id;
  db.prepare(`
    INSERT INTO customer_sources VALUES ('asaas',?,?,?,?,?,NULL,?)
    ON CONFLICT(source,source_account,external_id) DO UPDATE SET
      customer_id=coalesce(customer_sources.customer_id,excluded.customer_id),
      display_name=excluded.display_name,source_status=excluded.source_status,synchronized_at=excluded.synchronized_at
  `).run(account,row.id,linked || null,row.name,row.deleted?'cancelled':'active',timestamp());
  storeCustomerProfiles(db,'asaas',account,[row]);
}

const clean = value => ['string','number'].includes(typeof value) ? String(value).trim().slice(0,254) : '';

export function storeCustomerProfiles(db,source,account,rows) {
  const save = db.prepare(`
    INSERT INTO customer_source_profiles (source,source_account,external_id,profile)
    SELECT source,source_account,external_id,? FROM customer_sources
    WHERE source=? AND source_account=? AND external_id=?
    ON CONFLICT(source,source_account,external_id) DO UPDATE SET profile=excluded.profile
  `);
  let count = 0;
  for (const row of rows) {
    const address = row.address;
    const profile = source==='asaas' ? {
      document:documentNumber(row.cpfCnpj),email:row.email,phone:row.phone,mobile:row.mobilePhone,
      street:address,number:row.addressNumber,complement:row.complement,neighborhood:row.province,
      city:row.cityName,state:row.state,cep:row.postalCode,
    } : {
      document:documentNumber(row.document),legalName:row.legal_name,contactName:row.contact?.name,
      phone:row.contact?.phone,email:row.contact?.email,billingEmail:row.financial?.billing_email,
      street:address?.street,number:address?.number,complement:address?.complement,
      neighborhood:address?.neighborhood,city:address?.city,state:address?.state,cep:address?.cep,
    };
    const values = Object.fromEntries(Object.entries(profile).map(([key,value])=>[key,clean(value)]));
    count += save.run(JSON.stringify(values),source,account,String(row.id)).changes;
  }
  return count;
}

export function customerProfile(db,customer,account) {
  const read = db.prepare(`
    SELECT details.profile FROM customer_source_profiles details JOIN customer_sources src
      USING (source,source_account,external_id)
    WHERE src.customer_id=? AND (src.source<>'asaas' OR (src.source_account=? AND src.source_status='active'))
    ORDER BY CASE src.source WHEN 'atomos_chat' THEN 0 WHEN 'atomos_gestao' THEN 1 ELSE 2 END,
      CASE WHEN src.source_status='active' THEN 0 ELSE 1 END, src.synchronized_at DESC, src.external_id
  `);
  const profiles = read.all(customer.id,account).map(row=>JSON.parse(row.profile))
    .filter(profile=>profile.document && profile.document===customer.document);
  const value = key => profiles.find(item=>item[key])?.[key] || '';
  const address = profiles.find(item=>item.street) ?? profiles.find(item=>item.cep || item.city) ?? {};
  const phones = [...new Map(profiles.flatMap(item=>[item.mobile,item.phone]).filter(Boolean)
    .map(phone=>[digits(phone).replace(/^55(?=\d{10,11}$)/,''),phone])).values()];
  const billingEmail = db.prepare('SELECT email FROM customer_billing_emails WHERE financial_account_id=? AND customer_id=?')
    .get(account,customer.id)?.email || value('billingEmail');
  return {legalName:value('legalName'),contactName:value('contactName'),phones,
    email:value('email') || billingEmail,billingEmail,address};
}
