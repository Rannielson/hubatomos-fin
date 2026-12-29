# HubÁtomos

O HubÁtomos reúne clientes, produtos contratados, contratos, renovações e cobranças. A equipe entra com e-mail e senha e acessa Visão geral, Clientes e Financeiro / Fechamento.

## Stack local ÁtomosHub no Colima

A stack `compose.yaml` tem PostgreSQL, API Node.js, frontend Nginx e DocuSeal. A Carteira e o DocuSeal usam bancos e usuários distintos no PostgreSQL. O frontend escuta em `http://127.0.0.1:3212` e o DocuSeal em `http://127.0.0.1:3215`. PostgreSQL e API ficam na rede privada da stack.

```bash
docker-compose --context colima-atomoschat-test --env-file .env.atomos-hub up -d
docker-compose --context colima-atomoschat-test --env-file .env.atomos-hub ps
```

O arquivo `.env.atomos-hub.example` lista os parâmetros esperados. O arquivo real de ambiente fica fora do Git. Em uma nova instalação gere três senhas hexadecimais distintas para o administrador do PostgreSQL e os usuários dos dois serviços. Para atualizar dados operacionais no PostgreSQL, execute a manutenção **dentro da API**.

```bash
docker-compose --context colima-atomoschat-test --env-file .env.atomos-hub exec -T api node sync.mjs
```

O snapshot SQLite, o dump do PostgreSQL e a verificação de conteúdo ficam em `data/migracao/`. A migração exige um destino vazio, preserva IDs, verifica o conteúdo de todas as tabelas e avança as sequências. O SQLite original permanece no disco para recuperação. As instruções fora da stack abaixo usam SQLite para desenvolvimento e demonstração.

### Situação e inadimplência

Em **Clientes**, a coluna **Situação** permite ajustar o status direto na lista. Cancelar exige data e motivo. Alterações manuais ficam registradas. A régua considera boletos vinculados a produtos ativos e em aberto na última conciliação: o dia após o vencimento inicia a inadimplência, e a suspensão ocorre 15 dias depois. A situação local restringe novas emissões pelo fechamento; ela não muda a conta nas plataformas de origem.

### Contratos e assinatura

Em **Clientes**, abra o cadastro ou use **Ver produtos** na lista. Em **Contratos e renovações**, registre o contrato e abra **Enviar para assinatura**. Para ÁtomosChat, confira os dados preenchidos pelo cadastro e pela ficha comercial gravada no contrato. Complete os campos sem informação, os dois representantes e, para renovação, o resumo da parceria. **Baixar prévia** gera o PDF para conferência. A ação de envio cria acessos individuais da contratada e da contratante. O ÁtomosHub libera o PDF assinado depois da confirmação das duas assinaturas. Outros produtos podem usar um modelo de um signatário já disponível no DocuSeal.

Nas renovações do ÁtomosChat, depois de baixar a prévia, informe os dois representantes e selecione **Enviar convites por e-mail**. Cada representante recebe um link individual, solicita um código válido por 10 minutos e confirma o aceite do mesmo PDF. Os links têm validade de 14 dias para coleta de aceites. Depois dos dois aceites, a Carteira anexa as evidências, envia o arquivo ao selador do ÁtomosSign e disponibiliza o download após verificar o retorno. O QR apresenta o hash do PDF final e a impressão digital do certificado.

Para habilitar esse fluxo, defina `ATOMOSSIGN_PUBLIC_URL` com a origem HTTPS que encaminha `/assinar/` à Carteira, `ATOMOSSIGN_SECRET` com uma chave dedicada de pelo menos 32 caracteres e preencha `ATOMOSSIGN_SMTP_*`. O ÁtomosSign envia convites e códigos de acesso como Grupo Átomos <sign@atomoschat.com.br>. Configure `ATOMOSSIGN_SEALER_URL` com a URL HTTPS do selador corporativo e monte a CA pública e o token dedicado como arquivos somente leitura no contêiner da API. Aponte `ATOMOSSIGN_SEALER_CA_FILE` e `ATOMOSSIGN_SEALER_TOKEN_FILE` para esses arquivos. A chave privada fica no selador. O fluxo fica disponível quando esses serviços estiverem configurados.

Configure `DOCUSEAL_INTERNAL_URL`, `DOCUSEAL_PUBLIC_URL` e `DOCUSEAL_API_KEY` na API. No DocuSeal, aponte os eventos `submission.completed`, `submission.expired` e `form.declined` para `http://api:3000/webhooks/docuseal` na rede da stack. Use a chave desse webhook em `DOCUSEAL_WEBHOOK_SECRET`. A API também consulta solicitações pendentes periodicamente. Para habilitar os convites, aponte um domínio HTTPS para o DocuSeal e ajuste `DOCUSEAL_PUBLIC_URL`, `DOCUSEAL_HOST` e as variáveis `DOCUSEAL_SMTP_*` do arquivo de ambiente. Defina `DOCUSEAL_SEND_EMAIL=1` após conferir o envio SMTP.

O modelo original está em [contract-models/atomoschat](contract-models/atomoschat/LEIA-ME.md). O serviço privado de PDF usa Gotenberg. A imagem local do DocuSeal conserva a versão fixada e adiciona uma rota autenticada que importa o PDF e posiciona as assinaturas na página final. As solicitações e a consulta de documentos usam a API do DocuSeal. Para preencher o representante da Átomo por padrão, use `CONTRACT_SENDER_NAME` e `CONTRACT_SENDER_EMAIL`.

No endereço do contrato ÁtomosChat, a consulta automática por CNPJ usa a API pública do CNPJ.ws e mantém o formulário editável. **Buscar CEP** usa o ViaCEP. Confira o número e o complemento ao preencher pelo CEP.

#### Convites pelo Amazon SES e domínio público

Em `.env.atomos-hub`, configure `DOCUSEAL_SMTP_ADDRESS=email-smtp.us-east-2.amazonaws.com`, `DOCUSEAL_SMTP_PORT=587`, `DOCUSEAL_SMTP_ENABLE_STARTTLS=true` e `DOCUSEAL_SMTP_AUTHENTICATION=plain`. Use as credenciais SMTP do SES na região Ohio em `DOCUSEAL_SMTP_USERNAME` e `DOCUSEAL_SMTP_PASSWORD`. O remetente `sign@atomoschat.com.br` usa o domínio já verificado nessa região. O Gmail é o destinatário do teste.

No Cloudflare Zero Trust, crie um túnel gerenciado e associe o hostname `assinaturas.atomoschat.com.br` ao serviço `http://docuseal-public:8080` dentro do Docker. Guarde o token em `DOCUSEAL_TUNNEL_TOKEN`. Configure `DOCUSEAL_HOST=assinaturas.atomoschat.com.br`, `DOCUSEAL_PUBLIC_URL=https://assinaturas.atomoschat.com.br` e `DOCUSEAL_FORCE_SSL=true`. O proxy do túnel encaminha o DocuSeal e mantém a rota interna de importação de contratos acessível apenas na rede Docker.

```bash
docker-compose --context colima-atomoschat-test --env-file .env.atomos-hub --profile assinaturas-publicas up -d docuseal docuseal-tunnel api
curl --fail https://assinaturas.atomoschat.com.br/up
```

Com o endereço HTTPS respondendo e o SMTP autenticado, defina `DOCUSEAL_SEND_EMAIL=1` e recrie a API. Use um contrato fictício para conferir o convite desde o recebimento até a abertura do link.

## Uso local

Requer Node.js 24 ou superior. O servidor usa SQLite e não requer instalação de dependências.

```bash
cp .env.example .env
npm run user:add -- seu.email@empresa.com.br "Seu nome"
npm start
```

Abra [a Carteira local](http://localhost:3000). O cadastro é feito pelo operador no terminal e a senha é solicitada sem eco. A sessão dura oito horas. O banco local armazena os cadastros, o histórico importado e os usuários.

O processo usa `APP_ORIGIN` como endereço canônico para os formulários. Em hospedagem, configure esse valor com a URL HTTPS e use `PORT` e `BIND_HOST` de acordo com o proxy. Use um volume persistente para `DATABASE_PATH`.

## Operação

Com as credenciais preenchidas no ambiente do servidor ou em `.env`, rode `npm run sync`. A carga lê os cadastros autorizados, os pagadores e o histórico de cobranças. Nenhuma cobrança é criada durante a sincronização. Use um identificador distinto em `ASAAS_ACCOUNT_ID` por conta financeira e mantenha as credenciais de leitura e emissão vinculadas à mesma conta.

- **Visão geral** conta clientes únicos com ao menos um produto ativo e destaca os registros ativos sem vínculo. Recebido, A receber e Vencido consideram as cobranças da conta Asaas com vencimento no mês selecionado. Total soma os três valores. O filtro alterna entre o mês atual e o anterior. O ticket calcula a média dos valores contratados por cliente ativo com mensalidade completa e informa a cobertura.
- **Clientes** permite pesquisar, conciliar o vínculo do ÁtomosGestão, gerenciar os produtos no modal **Ver produtos**, editar condições comerciais, registrar e renovar contratos, selecionar pagador e classificar cobranças do Asaas. A associação de uma empresa do ÁtomosGestão ao cliente precisa ser confirmada pelo operador, pois a plataforma retorna apenas nome, ID e situação.
- **Financeiro / Fechamento** prepara a mensalidade do mês para as condições aprovadas e inclui os Starts preparados no cadastro. **Simular fechamento** atualiza a competência e mostra a prévia com os itens elegíveis, os boletos existentes e os casos em revisão. **Confirmar lote de fechamento** grava a fila no banco. A API emite um boleto por vez com intervalo padrão de 5 segundos, reconsulta o pagador antes da emissão e respeita a pausa informada pelo Asaas se houver limite. Pode-se sair da tela e acompanhar o mesmo lote depois. O sistema reserva cada emissão no banco e usa uma referência estável. Vínculos, vigências e lançamentos em revisão aparecem ao lado de cada item. Uma resposta incerta aguarda nova sincronização por referência antes de qualquer intervenção.
- As referências manuais continuam registrando a localização ou o código de contratos recebidos por outros canais.

Uma demonstração funciona com banco separado e provedor simulado. Configure `DEMO_MODE=1` e `DATABASE_PATH=data/demo.sqlite` para o cadastro de um usuário, `npm run demo:seed` e a inicialização. O ambiente de demonstração aceita somente contas financeiras de demonstração.

`npm run check` verifica a sintaxe. `npm test` cobre repetição de lote, conciliação de boleto pré-existente, retorno incerto e produto suspenso.

## Revisão comercial e conciliação em massa

Em **Financeiro / Fechamento**, abra **Ver pendências** para revisar somente produtos ativos sem valor mensal, sem vencimento ou sem aprovação. O editor salva na própria fila. Depois de aprovar, o produto sai da lista.

A conciliação em massa vincula boletos do mês como Mensalidade quando cliente, valor e vencimento identificam um produto ativo de forma única. Casos duplicados, divergentes e descrições de outros serviços ficam para revisão. Para conferir sem gravar, rode `npm run reconcile:monthly`. Para conferir no Asaas antes de rodar, use `npm run reconcile:monthly -- --refresh`. A opção `--apply` grava somente os vínculos na Carteira.

## Webhook do primeiro canal

Em **Integrações**, gere a URL e o token. Configure `ATOMOS_CHAT_WEBHOOK_ORIGIN` com o endereço HTTPS que encaminha `/webhooks/atomoschat` para a API. A stack usa o domínio público de assinaturas como padrão. No ÁtomosChat, cadastre a URL e o token no evento `empresa.primeiro_canal_conectado` e use **Enviar teste** para validar a conexão.

O evento agenda um Start por empresa na fila de emissão. O vencimento cai cinco dias corridos após o recebimento, no fuso de Recife. A automação usa as condições comerciais aprovadas na Carteira ou os valores do ÁtomosChat quando são compatíveis com o cadastro, consulta o CPF/CNPJ no Asaas e reaproveita o pagador correspondente. Para novos cadastros, leva o contato de cobrança e o endereço disponíveis no ÁtomosChat. Pendências e resultados ficam em **Integrações**. O fechamento libera a mensalidade após a emissão do Start para as novas ativações.

## Levantamento inicial de 2 de dezembro de 2026

| Fonte | Retorno observado | Uso no sistema |
| --- | --- | --- |
| ÁtomosChat | 51 contas com `status=active`, das quais 43 com financeiro ativo e 8 inadimplentes. As 51 possuem documento e plano. 42 têm valor mensal, 42 têm dia de vencimento, 10 têm valor de implantação e 9 têm prazo. | Importar situação operacional, plano e os parâmetros comerciais disponíveis. Preservar campos ausentes. |
| ÁtomosGestão | 28 empresas ativas no escopo autorizado. A API devolve ID, nome e situação. | Importar o vínculo operacional. Associar cada empresa a um cadastro da Carteira usando um vínculo confirmado, pois a chave atual não retorna documento, plano ou condições comerciais. |
| Asaas | 104 cadastros de pagador. Para vencimentos de 01 a 31/12/2026, houve 30 cobranças, todas do tipo `BOLETO` e com status `PENDING`. 1 tinha referência externa e 2 tinham ID de assinatura. | Importar pagadores, valor, vencimento, situação e URL do boleto. |

O cruzamento por CPF/CNPJ sem máscara vinculou 45 contas ativas do ÁtomosChat a 44 pagadores únicos. Em 16 contas havia pelo menos um boleto aberto no pagador vinculado, em 29 faltava boleto aberto no pagador e 6 não encontraram cadastro correspondente. Esses números são por conta do ÁtomosChat. Eles ainda não respondem à pendência por produto e não devem ser somados aos 28 cadastros ativos do ÁtomosGestão para obter um total de clientes únicos.

## Banco e integração

- `customers` representa o cliente consolidado e `customer_sources` registra os identificadores e estados por origem. Uma origem pode ficar pendente de vínculo. O status de cada produto é independente da situação da cobrança ou da conta em outra plataforma.
- `customer_products` vincula cliente e produto. `contracts` guarda valores, vencimento, documento assinado e a cadeia de renovações.
- `receivables` registra o que é devido por produto, competência e natureza. A competência é registrada independentemente da data de vencimento. Uma mensalidade tem unicidade por vínculo e competência. A consulta mensal deve distinguir boleto em aberto, competência paga, cobrança ainda não localizada e vínculo inconclusivo. Antes de indicar emissão, a Carteira precisa confirmar a conta a receber esperada e conferir se já existe uma cobrança vinculada ou que ainda aguarda conciliação.
- `payments` guarda identificação, método e situação do Asaas. `payment_items` relaciona um boleto a um ou mais itens do mesmo cliente e preserva o histórico de associação. O pagador usa CPF/CNPJ para conciliação inicial quando existe uma correspondência única. Boletos legados sem produto confirmado ficam em revisão. A descrição do boleto pode orientar a revisão.
- `charge_types` começa com Start e Mensalidade. O método `billingType=BOLETO` é armazenado separadamente. As regras comerciais têm vigência, beneficiário, produto e natureza, com valor fixo em centavos ou percentual em pontos-base. `commissions` guarda o cálculo realizado e a regra aplicada. O gatilho de apuração e a base bruta ou líquida ainda serão definidos.

## Asaas como infraestrutura financeira

O operador usa a Carteira para emitir, consultar e conciliar. A Carteira mantém a referência da cobrança, o cliente, o produto e a natureza. O Asaas registra o boleto e atualiza seu estado. O fluxo de implementação reserva a cobrança local antes de enviar ao Asaas, envia seu identificador em `externalReference`, salva o ID retornado e concilia o retorno por webhook. Em caso de resposta incerta, o fluxo deve pesquisar pela referência antes de tentar novamente.

A leitura atual foi feita na conta de produção autorizada. A API de cobranças funciona para cobrar em uma conta Asaas. Para operar com subcontas BaaS por recebedor, o Asaas orienta validar a habilitação da conta-pai e fazer o onboarding de cada subconta. O modelo guarda a conta financeira de origem em cada cobrança para comportar essa configuração. [BaaS no Asaas](https://docs.asaas.com/docs/cria%C3%A7%C3%A3o-de-subcontas-baas)

O lote usa a API de cobranças quando `ASAAS_WRITE_TOKEN` está configurado. A conciliação atual usa releitura da API. Webhook de status do Asaas, onboarding de subcontas e apuração de comissões ainda estão pendentes.

### Referências

- [OpenAPI do ÁtomosChat](https://api.atomoschat.com.br/openapi.yaml)
- [OpenAPI do ÁtomosGestão](https://app.atomosgestao.com.br/api/v1/openapi.json)
- [Consulta de cobranças no Asaas](https://docs.asaas.com/reference/listar-cobrancas)
- [Fluxo de criação e conciliação no Asaas](https://docs.asaas.com/docs/payments-overview)

O webhook do Asaas usa `POST /webhooks/asaas` com o token `ASAAS_WEBHOOK_TOKEN` no header `asaas-access-token`. Registra `PAYMENT_RECEIVED`, `INVOICE_AUTHORIZED` e `INVOICE_ERROR` uma vez por evento e conta financeira. A rota pode ser publicada pelo proxy do domínio de assinaturas. A recepção de eventos funciona independentemente da emissão fiscal.
