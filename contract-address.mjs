const postalDigits = value => String(value ?? '').replace(/\D/g,'');
const labelCep = value => {
  const digits = postalDigits(value);
  return digits.length===8 ? digits.replace(/^(\d{5})(\d{3})$/,'$1-$2') : '';
};

const registrationCache = new Map();

class AddressLookupError extends Error {
  constructor(status,message) {
    super(message);
    this.status = status;
  }
}

async function lookupJson(url,signal) {
  let response;
  try {
    response = await fetch(url,{headers:{Accept:'application/json'},redirect:'error',signal});
    if (response.ok) return await response.json();
  } catch {
    throw new AddressLookupError(503,'O serviço de endereço está indisponível. Confira o endereço ou tente novamente.');
  }
  if (response.status===404) throw new AddressLookupError(404,'Endereço não encontrado.');
  throw new AddressLookupError(503,'O serviço de endereço está indisponível. Confira o endereço ou tente novamente.');
}

const parts = values => values.map(value=>String(value ?? '').trim()).filter(Boolean);
const addressLine = (street,neighborhood,city,state) => parts([street,neighborhood,parts([city,state]).join('/')]).join(' - ');

export async function lookupContractAddress({cnpj,cep,demo}) {
  if (cep!==null) {
    const postalCode = labelCep(cep);
    if (!postalCode) throw new AddressLookupError(400,'Informe um CEP com oito dígitos.');
    const data = demo
      ? {logradouro:'Praça da Sé',bairro:'Sé',localidade:'São Paulo',uf:'SP',cep:postalCode}
      : await lookupJson('https://viacep.com.br/ws/'+postalDigits(postalCode)+'/json/',AbortSignal.timeout(4000));
    if (data.erro || !data.localidade || !data.uf || labelCep(data.cep)!==postalCode) {
      throw new AddressLookupError(404,'CEP não encontrado. Confira o número informado.');
    }
    return {cep:postalCode,address:addressLine(data.logradouro,data.bairro,data.localidade,data.uf),
      fields:{cep:postalCode,street:data.logradouro,neighborhood:data.bairro,city:data.localidade,state:data.uf}};
  }

  if (!/^\d{14}$/.test(cnpj ?? '')) throw new AddressLookupError(400,'O cliente precisa de um CNPJ válido para consultar.');
  const saved = registrationCache.get(cnpj);
  if (!demo && saved?.expires > Date.now()) return saved.address;
  const data = demo
    ? {cnpj,tipo_logradouro:'Rua',logradouro:'do Ensaio',numero:'10',bairro:'Centro',cidade:{nome:'Caruaru'},estado:{sigla:'PE'},cep:'55000-000'}
    : (await lookupJson('https://publica.cnpj.ws/cnpj/'+cnpj,AbortSignal.timeout(4200))).estabelecimento;
  if (postalDigits(data?.cnpj)!==cnpj) throw new AddressLookupError(404,'CNPJ não encontrado.');
  const type = String(data.tipo_logradouro ?? '').trim();
  const street = String(data.logradouro ?? '').trim();
  const fullStreet = street && type && !street.toLowerCase().startsWith(type.toLowerCase()+' ') ? type+' '+street : street;
  const postalCode = labelCep(data.cep);
  if (!street || !data.cidade?.nome || !data.estado?.sigla || !postalCode) {
    throw new AddressLookupError(404,'O CNPJ não retornou um endereço completo. Tente buscar pelo CEP.');
  }
  const address = {cep:postalCode,address:addressLine(parts([fullStreet,data.numero,data.complemento]).join(', '),
    data.bairro,data.cidade.nome,data.estado.sigla),fields:{cep:postalCode,street:fullStreet,number:data.numero,
    complement:data.complemento,neighborhood:data.bairro,city:data.cidade.nome,state:data.estado.sigla}};
  if (!demo) {
    if (registrationCache.size>=256) registrationCache.delete(registrationCache.keys().next().value);
    registrationCache.set(cnpj,{address,expires:Date.now()+3600000});
  }
  return address;
}
