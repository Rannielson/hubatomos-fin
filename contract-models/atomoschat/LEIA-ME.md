# Contrato do SuperAdmin ÁtomosChat

Este pacote contém o template HTML original do ÁtomosChat, com o CSS de impressão Noir, as fontes e a marca incorporadas. Os exemplos usam dados e valores fictícios para a contratante. O template preserva os dados institucionais da Átomo e o texto contratual existentes.

## Arquivos

| Arquivo | Uso |
|---|---|
| `contract.tmpl.html` | Arquivo-fonte editável. Contém as duas variantes e usa a sintaxe Go `html/template`. |
| `contrato-inicial.json` e `renovacao.json` | Exemplos das variáveis preenchidas, com valores já formatados em pt-BR. |
| `contrato-inicial.html` e `renovacao.html` | Versões preenchidas para abrir no navegador ou converter diretamente em PDF. |
| `output/pdf/` | Exemplos de contrato inicial e renovação, no formato A4, anteriores à assinatura. |
| `main.go` e `summary_sanitize.go` | Gerador de HTML para uso local. O sanitizador do resumo de renovação foi reaproveitado do backend. |

O template foi conferido com o arquivo da `main` em `0ae77ef37`. O identificador do conteúdo original no Git é `86de22925a62c851801ad182cc1e54c2930cf08e`.

## Fluxo atual no SuperAdmin

1. Em **Empresas → abrir empresa → Contratos → Gerar contrato**, o painel chama `POST /admin/tenants/{id}/contract`.
2. O backend carrega razão social, documento e endereço do perfil da empresa, limites do plano e condições da seção Financeiro. Quando existe um snapshot da proposta comercial aceita, ele prevalece para plano, valores, limites e prazo cobertos por esse snapshot. Vencimento vem do Financeiro.
3. O backend preenche o HTML e converte o documento em A4 no **Gotenberg/Chromium**, com os fundos de impressão ligados. O PDF contém capa, proposta comercial, anexo da API oficial do WhatsApp, cláusulas e área de assinaturas.
4. O backend grava o contrato e os dois signatários, contratada e contratante. Por padrão, o representante do cliente vem do primeiro administrador ativo, com e-mail de cobrança como alternativa. A API aceita ajustes opcionais de nome, e-mail, WhatsApp e CPF do signatário do cliente.
5. No D4Sign, o backend chama `POST /documents/{UUID-SAFE}/uploadbinary` com o PDF em Base64, sem prefixo de data URI. Guarda o UUID retornado, cadastra cada signatário em `POST /documents/{UUID-DOCUMENT}/createlist` e salva as respectivas chaves. Em seguida chama `POST /documents/{UUID-DOCUMENT}/sendtosigner` com `workflow: "0"` e deixa o contrato aguardando assinatura. Se falhar após o upload, o fluxo atual tenta cancelar o documento no provedor e registra a falha localmente. [Documentação do D4Sign](https://docapi.d4sign.com.br/docs/endpoints-2)
6. O webhook em `POST /webhooks/d4sign` associa o UUID ao contrato. O evento `type_post=4` registra assinatura parcial e `type_post=1` finaliza o documento. Na conclusão, o backend baixa o arquivo assinado via `POST /documents/{UUID-DOCUMENT}/download` com `type: "PDF"`, armazena e disponibiliza o PDF. No contrato inicial, a conclusão também aciona o onboarding.

O fluxo de renovação usa o mesmo template. `POST /admin/tenants/{id}/renewals` aplica o reajuste sobre a mensalidade atual e inclui uma página de resumo da parceria. A regra atual aceita reajuste de 8% a 15%.

## Campos para mapear no outro sistema

| Campos do template | Origem e formato |
|---|---|
| `ClientName`, `LegalName`, `Document` | Nome de exibição, razão social e CNPJ/CPF da empresa. |
| `Address`, `CEP` | Endereço montado com logradouro, número, bairro e cidade/UF, mais o CEP. |
| `PlanName`, `LimiteAtendentes`, `QuantidadeNumerosWhatsApp`, `LimiteContatosAtivos` | Plano e franquias. Quantidades entram como texto, por exemplo `3.000`. Há planos cuja política de usuários é apresentada em texto. |
| `MonthlyValue`, `SetupValue` | Mensalidade e implantação, em texto monetário como `R$ 789,90`. |
| `TermLabel`, `DueDay` | Fidelização em texto como `12 meses` e dia do mês como número. |
| `ProposalDate`, `ContractNumber` | Data de emissão em `DD/MM/AAAA` e número do documento. |
| `ContractType`, `PartnershipSummaryHTML` | Use `renewal` para renovação e passe o resumo pelo sanitizador fornecido. No contrato inicial, use texto vazio nesses campos. |

O cadastro dos signatários é feito no provedor de assinatura. Os dados da contratada, seus links institucionais e as cláusulas estão diretamente no HTML. Caso o outro sistema emita contratos por uma entidade diferente, confira esses trechos antes de usá-lo.

## Gerar o documento fora do ÁtomosChat

Se o destino aceita upload de PDF, comece pelo exemplo anexado para conferir o formato. Para emitir cada contrato com os dados correspondentes, altere uma cópia do JSON e gere o HTML. O exemplo abaixo parte desta pasta e usa Go 1.26 e um Gotenberg 8 em execução local.

```sh
go run . -data contrato-inicial.json -output index.html

curl --fail --silent --show-error \
  -F 'files=@index.html;filename=index.html' \
  -F 'preferCssPageSize=true' \
  -F 'printBackground=true' \
  http://127.0.0.1:3000/forms/chromium/convert/html \
  --output contrato.pdf
```

O template tem rodapés numerados no HTML. Confira a paginação com nomes e endereços extensos, pois o conteúdo pode avançar para a página seguinte.

Se o sistema usar outro provedor de assinatura, mantenha a composição do HTML e a geração do PDF. Substitua as etapas de upload, cadastro dos signatários, envio, recebimento dos eventos e download do assinado pelas operações equivalentes no provedor escolhido.
