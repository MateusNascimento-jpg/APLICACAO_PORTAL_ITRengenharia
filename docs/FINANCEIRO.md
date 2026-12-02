# Financeiro — um cartão por contrato (somente leitura)

Área do Portal do Cliente para consultar os contratos gerados a partir de
propostas aceitas e seus documentos. **Cada contrato é UM cartão; em
"Detalhes", o contrato e cada parcela aparecem em blocos separados.** As
parcelas (tabela **Notas Fiscais**, um registro por parcela) são lidas e
validadas no servidor; cada uma chega à tela com identificação, percentual,
valor, status, datas e os próprios NFSe/boleto.
Não há escrita: nenhum endpoint altera Airtable, MySQL ou envia notificações.
Correções de dado que antes dependeriam da equipe no Airtable (status vencido,
total recebido) são resolvidas na leitura, por código.

## Arquivos

| Arquivo | Papel |
|---|---|
| `lib/financeiro/schema.js` | IDs reais de tabelas/campos da base `ITR Financeiro` e enumerações oficiais |
| `lib/financeiro/mapper.js` | Funções puras: normalização de valores, status efetivo da parcela (`statusEfetivo`), situação consolidada do contrato (`situacaoContrato`), parcela pública (`parcelaPublica`) e JSON público |
| `lib/financeiro/service.js` | Cadeia de autorização e consultas por Record ID, refeita a cada pedido (sem cache) |
| `lib/financeiro/documentos.js` | Download seguro de anexos (allowlist de host, redirect, tipo, assinatura, tamanho) e limitador de downloads simultâneos/memória |
| `lib/financeiro/routes.js` | `GET /api/financeiro` e `GET /api/financeiro/documentos/:tipo/:registroId/:anexoId` |
| `public/assets/js/financeiro.js` / `public/assets/css/financeiro.css` | Interface (cartão por contrato, Detalhes inline com contrato e parcelas, estados); sem abas |

`finance-airtable.js` ganhou apenas dois exports de leitura (`listarRegistros`,
`obterRegistro`); a lógica de Propostas não mudou.

## Autorização (falha fechada)

Somente sessões `GeneratedClient` e `Cliente`. Visualização DEV e Diretor não
acessam o Financeiro. A cada pedido:

1. CNPJ da sessão → registro **único** em `Clientes` (duplicado = negado).
2. Propostas ligadas **somente** a esse cliente com `Status` exatamente `Aceita`,
   relidas no Airtable (o cache da lista de propostas não basta).
3. Contratos alcançados por essas propostas e cujo campo `Proposta` aponta para
   **exatamente uma** delas.
4. Notas Fiscais listadas em `Contratos.Parcelas` **e** cujo campo `Contrato`
   aponta de volta para o mesmo contrato.

Lookups (`Cliente`, `Status do Contrato`, `Anexo Contrato` da NF) não são usados
para autorizar. Qualquer quebra remove o registro e gera log com código e
Record ID (sem CNPJ, nome, valor ou URL): `FIN_CLIENTE_DUPLICADO`,
`FIN_CLIENTE_DIVERGENTE`, `FIN_PROPOSTA_VINCULO_CONTRATO_INVALIDO`,
`FIN_CONTRATO_AUSENTE`, `FIN_CONTRATO_VINCULO_AMBIGUO`,
`FIN_CONTRATO_PROPOSTA_NAO_AUTORIZADA`, `FIN_CONTRATO_PARCELAS_INVALIDAS`,
`FIN_FATURA_AUSENTE`, `FIN_FATURA_VINCULO_INCONSISTENTE`,
`FIN_PARCELA_NAO_CLASSIFICADA`, `FIN_CONTRATO_SEM_PARCELAS_INCONSISTENTE`.

Documentos refazem a cadeia inteira; o registro da fatura só é lido depois de
confirmado que pertence a um contrato autorizado. Negações respondem 404
genérico. O arquivo é baixado pelo servidor e entregue com `Cache-Control:
no-store`; a URL do Airtable nunca chega ao navegador.

## Cartão por contrato (decisão de 01/12/2026)

Substitui a tabela de uma linha por contrato com a coluna "Situação" (24/10).
O problema: um contrato com Entrada paga e Parcela 2 a vencer aparecia só como
"A Vencer", com os dois boletos listados iguais; o cliente não sabia qual
parcela estava paga nem qual documento era de qual parcela.

**Cartão (resumo, sem a palavra "Situação"):**

* nome do contrato, "Proposta N" e "Assinado em" (`Contratos.Data de Assinatura`, quando houver);
* **valor total** (`Proposta.Valor da Proposta`, nunca soma de parcela; ausente = "—")
  e a condição de pagamento com a divisão em % ("Entrada + Parcela Final · 50% + 50%");
* barra e texto de quanto foi pago: "1 de 2 parcelas pagas · R$ 5.000,00 de R$ 10.000,00 (50%)",
  ou "Nenhuma parcela paga ainda";
* uma linha com o próximo passo, sempre com ícone e texto: parcela vencida
  ("Parcela 2 vencida em 30/10/2026"), próximo vencimento ("Próximo vencimento:
  Parcela 2 · hoje, 01/12/2026"), parcela aguardando emissão da NF ou "Todas as
  parcelas pagas". Contrato cancelado, em conferência ou sem parcelas mostra só
  essa linha, sem barra.

**Detalhes (inline, recolhidos por padrão):**

1. **Contrato**: status do contrato (`Contratos.Status do Contrato`), prazo
   para pagamento, **Responsável Comercial** e os documentos do contrato
   (proposta e comprovante). O nome é o mesmo do "Responsável pela assinatura do
   contrato" no Comprovante de Contrato (o rótulo do card é mais curto para
   caber na grade): `Clientes.Nome Contato Cliente` da base principal do Portal,
   buscado pelo CNPJ da sessão (`buscarContatoContrato`) e enviado como
   `assinante` em `GET /api/financeiro`. É um nome por cliente, igual em
   todos os contratos, e mostra o cadastro atual (o PDF guarda o do dia do
   aceite). Campo vazio ou consulta com falha = "Não informado", sem bloquear
   o painel.
2. **Parcelas**: um cartão por parcela, na ordem comercial, com nome,
   **percentual**, valor, selo de status (ícone + texto: "Pago em…", "Vence em…",
   "Vence hoje", "Vencida em…", "Aguardando emissão da NF"), uma nota que explica
   o vencimento ("NF emitida em 26/11/2026 · prazo de 5 dias" ou "Vence 5 dias
   após a emissão da NF.") e a nota fiscal e o boleto **dessa** parcela. O
   boleto de parcela paga continua disponível, em segundo plano ("Boleto ·
   parcela paga"). Duas colunas quando cabem, uma no celular.

Contrato válido sem nenhuma nota aparece com "Parcelas em preparação pela ITR".

### Parcelas no JSON público

`contratos[].parcelas` traz, para cada nota autorizada com status oficial não
cancelado:

```json
{
  "identificacao": "Parcela de Entrada",
  "percentual": 0.5,
  "valor": 5000,
  "status": "Pago",
  "vencimento": "2026-12-01",
  "dataEmissaoNf": "2026-11-26",
  "dataPagamento": "2026-11-26",
  "documentos": [{ "tipo": "nfse", "rotulo": "Nota fiscal", "registroId": "rec…", "anexoId": "att…" }]
}
```

* `percentual` vem de `Notas Fiscais.Porcetagem` (grafia do Airtable), fração
  de 0 a 1; fora disso, `null` e a tela omite o %.
* `valor` vem de `Notas Fiscais.Valor da Parcela`. **`Valor Pago` não sai do
  servidor**: com retenção de impostos ele difere do valor da parcela, e o
  campo costuma ficar vazio quando a nota é marcada como paga.
* `dataPagamento` só é enviada quando o status é `Pago`.
* O total pago do cartão soma o valor (ou o %) das parcelas com status `Pago`.
  Os campos `Total Recebido`/`Total a Receber` do Airtable não são usados: eles
  somam `Valor Pago` e mostram 0% quando ele está vazio.
* Não há Record ID novo: o da nota só aparece como origem dos documentos dela,
  como já acontecia.

O vencimento vem de `Notas Fiscais.Vencimento` (emissão da NF + prazo, no
próprio Airtable); antes da emissão é `null` e a tela explica o prazo em vez de
dizer "Vencimento não informado". Datas são de calendário (`AAAA-MM-DD` na API,
`DD/MM/AAAA` na tela).

### Status efetivo (`mapper.statusEfetivo`)

`Status do Pagamento` é preenchido à mão e nada troca "A Vencer" por "Vencido"
quando a data passa. Na leitura, uma parcela `A Vencer` cujo vencimento já
passou vira **Vencido**, pela data de Brasília (`painel.hoje`, também enviado
à tela para o "vence hoje"). No dia do vencimento ela ainda é "A Vencer". Os
demais status do Airtable são mantidos. O Airtable nunca é alterado.

`Notas Fiscais.Parcela` reconhece Entrada, Única e números explícitos, incluindo
`- Parcela Entrada`, `- Parcela 2`, `- Parcela Única`,
`C232 - Parcela Única` e `C113-2026 - Parcela Entrada`. Apenas um separador
inicial válido seguido de "Parcela" é removido. Valores ambíguos, malformados
ou conflitantes continuam indisponíveis (`identificacao: null`), sem inventar
numeração pela posição ou pela data.

A ordenação comercial determinística mantém Entrada primeiro, números em ordem
numérica, Única como categoria própria e identificações desconhecidas ao final.
Record IDs existentes são usados apenas para desempate interno. A ordenação
não altera a fatura de origem dos dados ou a ordem consolidada dos documentos.

### Situação consolidada (`mapper.situacaoContrato`)

`Status do Contrato` e `Status do Pagamento` são fontes distintas. A situação
deriva das Notas Fiscais (já com o status efetivo) e só usa o contrato para
cancelamento. Ela não aparece mais como palavra na tela: o cartão usa
Cancelado e Em conferência para trocar a barra por uma linha explicativa.

1. contrato `Cancelado` → **Cancelado** (com nota "Cobrança em revisão pela ITR" se houver nota `A Vencer`/`Vencido`);
2. nota fora do enum oficial, nota listada mas recusada pelo vínculo, ou lista de parcelas malformada → **Em conferência**;
3. sem notas: contrato `Ativo`/sem status → **Em preparação**; `Concluído`/`Inadimplente` → **Em conferência**;
4. notas aplicáveis = todas exceto `Cancelado`; nenhuma aplicável → **Em conferência**;
5. alguma `Vencido` → **Vencido**; senão alguma `A Vencer` → **A Vencer**; senão alguma `Aguardando Emissão da NF` → **Aguardando Emissão da NF**;
6. todas as aplicáveis `Pago` → **Pago**.

Uma nota paga nunca torna o contrato "Pago" (ex.: `Pago` + `A Vencer` = **A Vencer**).

## Documentos

Documentos do **contrato** (`contratos[].documentos`), nesta ordem: **Proposta
comercial** → **Comprovante de Contrato**.

Documentos de cada **parcela** (`contratos[].parcelas[].documentos`): "Nota
fiscal" (NFSe) e depois "Boleto", vindos da **mesma Nota Fiscal** autorizada.
NFSe e boleto ficam juntos porque dividem o mesmo status e o mesmo vencimento.
Notas canceladas ou sem status oficial não aparecem nem oferecem documento.
Nunca se associa um documento por posição visual ou pela data. O nome original
do arquivo aparece em segundo plano, abaixo do tipo. As rotas autenticadas e a
revalidação de autorização a cada download continuam iguais, assim como a
proposta aceita e o comprovante imutáveis.

| Tipo | Origem |
|---|---|
| `proposta-aceita` | versão congelada do aceite (`portal_proposal_artifacts`), servida por `/api/propostas/:id/proposta-aceita`; substitui o anexo atual do Airtable quando existe |
| `comprovante` | `Comprovante de Contrato.pdf` do aceite, servido por `/api/propostas/:id/comprovante` |
| `proposta` | `Proposta.Proposta` da proposta do contrato (aceites legados, sem artefato) |
| `nfse` | `Notas Fiscais.NFSe` |
| `boleto` | `Notas Fiscais.Boleto` |

Não existe tipo "contrato formal": o schema atual não comprova um arquivo de
contrato assinado (`Anexo Contrato` é lookup do PDF da proposta). Tipos de
arquivo aceitos: PDF, PNG, JPEG (abrir) e XML (baixar).

## Estados da área (campo `estado` da API)

| Estado | Quando | Tela |
|---|---|---|
| `disponivel` | há ao menos um contrato listável | cartões + aviso só para itens recusados (proposta aceita ainda sem contrato não gera aviso) |
| `conferencia` | nenhum contrato listável e há proposta/contrato recusado por vínculo inválido | "Informações em conferência" |
| `processamento` | só há proposta aceita sem contrato cadastrado (o contrato é criado manualmente pela equipe) | "Preparando informações financeiras" (texto aprovado) |
| `vazio` | nada aplicável | "Nenhum contrato disponível no momento." |

Problemas de parcela não escondem o contrato: o cartão aparece com
"Informações em conferência pela ITR" (o código vai para o log). A API não
devolve a coleção `faturas`.

`conferencia` tem prioridade sobre `processamento`: dado inconsistente nunca é
apresentado como "em preparação". O cliente vê só contagens; os Record IDs
vão para o log do servidor.

## Cache e consistência

* **Sem cache de dados financeiros**: cada `GET /api/financeiro` e cada documento
  relê cliente, propostas, contratos e faturas. O navegador também não reaproveita
  dados (cada abertura da área consulta a API) e usa `Cache-Control: no-store`.
* `finance-airtable.js` mantém seus caches existentes (lista de clientes 60 s,
  lista de propostas 30 s). No Financeiro eles só **sugerem candidatos**: o
  cadastro do cliente e cada proposta são relidos e conferidos. Efeito residual:
  um segundo cadastro com o mesmo CNPJ criado há menos de 60 s só passa a ser
  detectado (e negado) quando a lista de clientes é recarregada.
* Sem polling. O menu Financeiro é reavaliado quando a guia volta ao foco (no
  máximo a cada 30 s), para refletir um aceite confirmado em outra guia.
* A automação do Airtable não é chamada.

## Downloads simultâneos e memória

O arquivo é lido inteiro para validar a assinatura antes de responder. Limites
(`lib/financeiro/documentos.js`): 15 MiB por arquivo, 6 downloads simultâneos no
servidor, 2 por conta (CNPJ) e orçamento global de 48 MiB em memória. Excedeu:
`429` (conta) ou `503` (servidor/orçamento) com `Retry-After: 5`. Com
`Content-Length` o arquivo vai direto para um único buffer (sem cópia extra).

## Eventos futuros de e-mail (NÃO implementados)

Candidatos para uma fase própria no serviço de Notificações (HMAC já existente):
NFSe disponibilizada, boleto disponibilizado, vencimento próximo e parcela paga.
Antes de implementar: chave de idempotência por `NotaFiscal + evento + anexo`,
consentimento e destinatários do cadastro financeiro, auditoria de envio e
nenhum disparo a partir de consultas do Portal.
