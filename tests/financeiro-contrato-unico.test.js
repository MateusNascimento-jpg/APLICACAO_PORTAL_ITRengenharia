'use strict';

// Critério de aceitação do Financeiro (decisão de 01/12/2026, substitui a
// tabela de 24/10): UM cartão por CONTRATO, sem a palavra "Situação", com
// valor, divisão em %, quanto foi pago e o próximo passo. "Detalhes" abre o
// contrato e cada parcela em blocos separados, cada parcela com %, valor,
// status (ícone + texto) e os próprios documentos. Um contrato nunca vira
// "Pago" por causa de uma única parcela paga. O teste executa o financeiro.js
// real sobre um DOM mínimo, alimentado pelo serviço + mapper reais com uma
// base Airtable fictícia em memória.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const S = require('../lib/financeiro/schema');
const { createFinanceiroService } = require('../lib/financeiro/service');
const { criarBaseFicticia, criarBaseContratosDemo, CNPJ_A, IDS, rid, aid } = require('./helpers/financeiro-fixtures');
const { criarDocumento } = require('./helpers/mini-dom');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'public/portal.html'), 'utf8');
const codigo = fs.readFileSync(path.join(root, 'public/assets/js/financeiro.js'), 'utf8');
const P = S.PROPOSTA;
const N = S.NOTAS_FISCAIS;

const baseC02C03 = () => criarBaseContratosDemo();

// IDs e tags do painel Financeiro lidos do portal.html real.
function estruturaFinanceiro() {
    const inicio = html.indexOf('id="painelFinanceiro"');
    const fim = html.indexOf('</section>', inicio);
    const trecho = html.slice(html.lastIndexOf('<', inicio), fim);
    const estrutura = [...trecho.matchAll(/<([a-z]+)[^>]*\bid="([^"]+)"/g)].map(m => [m[2], m[1]]);
    estrutura.push(['navFinanceiro', 'button']);
    return estrutura;
}

async function executarFinanceiro(resposta) {
    const document = criarDocumento(estruturaFinanceiro());
    document.getElementById('painelFinanceiro').hidden = true;
    const pedidos = [];
    const sandbox = {
        document,
        window: { addEventListener() {}, scrollTo() {}, location: { replace() {} } },
        NAVEGACAO_ATUAL: { propostas: true, financeiro: true },
        ocultarViewsPortal() {}, limparNavAtiva() {}, ativarViewInicial() {}, aplicarIcones() {},
        ITR: { jsonSeguro: resp => resp.json() },
        AbortController, setTimeout, clearTimeout, Set, Intl, Date, Object, Array, String, Number, Math, isFinite, isNaN,
        fetch(url) {
            pedidos.push(url);
            return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(JSON.parse(JSON.stringify(resposta))) });
        },
    };
    vm.createContext(sandbox);
    vm.runInContext(codigo, sandbox, { filename: 'financeiro.js' });
    document.getElementById('navFinanceiro').click();
    for (let i = 0; i < 5; i += 1) await new Promise(r => setImmediate(r));
    return { document, pedidos };
}

function cartoesDeContrato(document) {
    return document.getElementById('financeiroTabela').querySelectorAll('li.financeiro-contrato');
}

async function painelDe(base, cnpj = CNPJ_A, agora = '2026-10-24T12:00:00Z') {
    const service = createFinanceiroService({ airtable: base.airtable, agora: () => Date.parse(agora) });
    const painel = await service.carregarPainel(cnpj);
    return { sucesso: true, financeiroHabilitado: true, ...painel };
}

test('API pública: um item por contrato; parcelas com %, valor, status, datas e documentos, sem valor pago nem textos brutos', async () => {
    const { base, ids } = baseC02C03();
    const dados = await painelDe(base);
    assert.equal(dados.faturas, undefined, 'a coleção de faturas não sai do servidor');
    assert.equal(dados.hoje, '2026-10-24', 'referência de "hoje" no fuso de Brasília');
    assert.deepEqual(dados.contratos.map(c => c.nome), ['C02', 'C03']);
    const json = JSON.stringify(dados);
    for (const proibido of ['C02 - Parcela', 'C03 - Parcela', '"parcela"', 'valorParcela', 'valorPago', 'airtableusercontent']) {
        assert.ok(!json.includes(proibido), `${proibido} não pode chegar ao navegador`);
    }
    const c02 = dados.contratos.find(c => c.id === ids.c02);
    assert.equal(c02.situacao, 'A Vencer', 'Pago + A Vencer não é "Pago"');
    assert.equal(c02.valorTotal, 24500, 'valor total vem de Proposta.Valor, não da parcela');
    assert.equal(c02.status, 'Ativo');
    assert.equal(c02.dataAssinatura, '2026-09-28');
    assert.deepEqual(c02.documentos.map(d => d.tipo), ['proposta'], 'NFSe e boleto ficam dentro da parcela');
    assert.deepEqual(c02.parcelas.map(p => [p.identificacao, p.percentual, p.valor, p.status, p.dataPagamento, p.documentos.map(d => d.tipo).join('+')]), [
        ['Parcela 1', 0.5, 12250, 'Pago', '2026-10-10', 'nfse'],
        ['Parcela 2', 0.5, 12250, 'A Vencer', null, 'nfse+boleto'],
    ]);
    const c03 = dados.contratos.find(c => c.id === ids.c03);
    assert.equal(c03.situacao, 'Aguardando Emissão da NF');
    assert.equal(c03.valorTotal, 8900);
    assert.equal(c03.dataAssinatura, null);
});

test('tela: um cartão por contrato com valor, divisão em %, progresso e próximo passo; sem tabela nem abas', async () => {
    const { base, ids } = baseC02C03();
    const { document, pedidos } = await executarFinanceiro(await painelDe(base));
    assert.deepEqual(pedidos, ['/api/financeiro']);
    const area = document.getElementById('financeiroTabela');
    assert.equal(area.hidden, false);
    const cartoes = cartoesDeContrato(document);
    assert.deepEqual(cartoes.map(li => li.getAttribute('data-id')), [ids.c02, ids.c03], 'um cartão por contrato');
    assert.equal(area.querySelectorAll('.financeiro-detalhes-btn').length, 2, 'um botão Detalhes por contrato');
    assert.equal(area.querySelectorAll('table').length, 0, 'sem a tabela antiga');
    assert.equal(area.querySelectorAll('[role="tab"]').length, 0);
    assert.equal(document.getElementById('financeiroAbas'), null, 'barra de abas removida do DOM');

    const [c02, c03] = cartoes;
    assert.equal(c02.querySelector('.financeiro-contrato-nome').textContent, 'C02');
    assert.equal(c02.querySelector('.financeiro-contrato-meta').textContent, 'Proposta 02 · Assinado em 28/09/2026');
    assert.match(c02.querySelector('.financeiro-contrato-total').textContent, /24\.500,00Entrada \+ parcela final · 50% \+ 50%$/);
    assert.equal(c02.querySelector('progress').getAttribute('value'), '50');
    assert.match(c02.querySelector('.financeiro-progresso-texto').textContent,
        /^1 de 2 parcelas pagas · R\$\s12\.250,00 de R\$\s24\.500,00 \(50%\)$/);
    assert.equal(c02.querySelector('.financeiro-contrato-situacao').textContent, 'Próximo vencimento: Parcela 2 · 30/10/2026');
    assert.doesNotMatch(c02.querySelector('.financeiro-contrato-resumo').textContent, /Situação/, 'cartão sem a palavra "Situação"');

    assert.equal(c03.querySelector('.financeiro-contrato-meta').textContent, 'Proposta 03', 'sem data de assinatura, nada inventado');
    assert.match(c03.querySelector('.financeiro-contrato-total').textContent, /Parcela única · 100%$/);
    assert.equal(c03.querySelector('.financeiro-progresso-texto').textContent, 'Nenhuma parcela paga ainda');
    assert.equal(c03.querySelector('progress').getAttribute('value'), '0');
    assert.equal(c03.querySelector('.financeiro-contrato-situacao').textContent, 'Próxima parcela: Parcela Única · aguardando emissão da NF');
});

test('Detalhes: responsável pela assinatura vem do painel e aparece igual em cada contrato', async () => {
    const { base, ids } = baseC02C03();
    const { document } = await executarFinanceiro({ ...(await painelDe(base)), assinante: 'Maria Souza' });
    for (const id of [ids.c02, ids.c03]) {
        document.getElementById('financeiroTabela').querySelector(`.financeiro-detalhes-btn[data-id="${id}"]`).click();
        const dd = document.getElementById('fin-det-' + id).querySelectorAll('dd');
        assert.equal(dd[dd.length - 1].textContent, 'Maria Souza');
    }
});

test('Detalhes: começa recolhido; abre só o contrato clicado, com o contrato e cada parcela separados', async () => {
    const { base, ids } = baseC02C03();
    const { document } = await executarFinanceiro(await painelDe(base));
    const detalhe02 = document.getElementById('fin-det-' + ids.c02);
    const detalhe03 = document.getElementById('fin-det-' + ids.c03);
    assert.equal(detalhe02.hidden, true, 'não abre tudo por padrão');
    assert.equal(detalhe03.hidden, true);

    const botao = document.getElementById('financeiroTabela').querySelector(`.financeiro-detalhes-btn[data-id="${ids.c02}"]`);
    botao.click();
    assert.equal(detalhe02.hidden, false);
    assert.equal(detalhe03.hidden, true, 'detalhes independentes');
    assert.equal(botao.getAttribute('aria-expanded'), 'true');

    assert.deepEqual(detalhe02.querySelectorAll('h4').map(h => h.textContent), ['Contrato', 'Parcelas']);
    assert.deepEqual(detalhe02.querySelectorAll('dt').map(dt => dt.textContent),
        ['Status do contrato', 'Prazo para pagamento', 'Responsável pela assinatura do contrato']);
    assert.deepEqual(detalhe02.querySelectorAll('dd').map(dd => dd.textContent), ['Ativo', '10 dias após a emissão da NF', 'Não informado']);
    const docsContrato = detalhe02.querySelector('.financeiro-secao-contrato').querySelectorAll('li.financeiro-documento');
    assert.deepEqual(docsContrato.map(li => li.querySelector('strong').textContent), ['Proposta comercial']);

    const [p1, p2] = detalhe02.querySelectorAll('li.financeiro-parcela');
    assert.equal(detalhe02.querySelectorAll('li.financeiro-parcela').length, 2);
    assert.equal(p1.querySelector('.financeiro-parcela-nome').textContent, 'Parcela 1');
    assert.equal(p1.querySelector('.financeiro-parcela-percentual').textContent, '50%');
    assert.match(p1.querySelector('.financeiro-parcela-valor').textContent, /^R\$\s12\.250,00$/);
    assert.equal(p1.querySelector('.financeiro-selo').textContent, 'Pago em 10/10/2026');
    assert.ok(p1.querySelector('.financeiro-selo').classList.contains('pago'));
    assert.equal(p1.querySelector('.financeiro-parcela-nota').textContent, 'NF emitida em 01/10/2026 · prazo de 10 dias');
    assert.deepEqual(p1.querySelectorAll('li.financeiro-documento').map(li => li.querySelector('strong').textContent), ['Nota fiscal']);

    assert.equal(p2.querySelector('.financeiro-parcela-percentual').textContent, '50%');
    assert.equal(p2.querySelector('.financeiro-selo').textContent, 'Vence em 30/10/2026');
    const docs2 = p2.querySelectorAll('li.financeiro-documento');
    assert.deepEqual(docs2.map(li => li.querySelector('strong').textContent), ['Nota fiscal', 'Boleto']);
    assert.equal(docs2[1].querySelector('a').getAttribute('aria-label'), 'Abrir Boleto da Parcela 2: Boleto_0202.pdf');
    for (const li of detalhe02.querySelectorAll('li.financeiro-documento')) {
        assert.match(li.querySelector('a').href, /^\/api\/financeiro\/documentos\/(proposta|nfse|boleto)\/rec[A-Za-z0-9]{14}\/att[A-Za-z0-9]{14}$/);
    }
    assert.doesNotMatch(detalhe02.textContent, /Valor pago|Identificação da parcela/);

    botao.click();
    assert.equal(detalhe02.hidden, true, 'Detalhes recolhe de novo');
    assert.equal(botao.getAttribute('aria-expanded'), 'false');
});

test('data passada vira "Vencida" sem mexer no Airtable; boleto de parcela paga fica em segundo plano', async () => {
    const { base, ids } = baseC02C03();
    base.registro(S.TABELAS.NOTAS_FISCAIS, rid('Nf0201')).fields[N.BOLETO] = [{
        id: aid('Bol0201'), filename: 'Boleto_0201.pdf', type: 'application/pdf', size: 1000, url: 'https://v5.airtableusercontent.com/x',
    }];
    const dados = await painelDe(base, CNPJ_A, '2026-11-05T12:00:00Z');
    assert.equal(base.registro(S.TABELAS.NOTAS_FISCAIS, rid('Nf0202')).fields[N.STATUS_PAGAMENTO], 'A Vencer', 'Airtable intacto');
    const c02 = dados.contratos.find(c => c.id === ids.c02);
    assert.equal(c02.parcelas[1].status, 'Vencido');
    assert.equal(c02.situacao, 'Vencido');

    const { document } = await executarFinanceiro(dados);
    const situacao = cartoesDeContrato(document)[0].querySelector('.financeiro-contrato-situacao');
    assert.equal(situacao.textContent, 'Parcela 2 vencida em 30/10/2026');
    assert.ok(situacao.classList.contains('vencido'));
    const [p1, p2] = document.getElementById('fin-det-' + ids.c02).querySelectorAll('li.financeiro-parcela');
    assert.equal(p2.querySelector('.financeiro-selo').textContent, 'Vencida em 30/10/2026');
    assert.ok(p2.classList.contains('vencido'));
    const boletoPago = p1.querySelectorAll('li.financeiro-documento')[1];
    assert.ok(boletoPago.classList.contains('quitado'));
    assert.equal(boletoPago.querySelector('strong').textContent, 'Boleto · parcela paga');
});

test('no dia do vencimento: "vence hoje" no cartão e na parcela', async () => {
    const { base, ids } = baseC02C03();
    const dados = await painelDe(base, CNPJ_A, '2026-10-30T15:00:00Z');
    const { document } = await executarFinanceiro(dados);
    assert.equal(cartoesDeContrato(document)[0].querySelector('.financeiro-contrato-situacao').textContent,
        'Próximo vencimento: Parcela 2 · hoje, 30/10/2026');
    const p2 = document.getElementById('fin-det-' + ids.c02).querySelectorAll('li.financeiro-parcela')[1];
    assert.equal(p2.querySelector('.financeiro-selo').textContent, 'Vence hoje (30/10/2026)');
});

test('proposta aceita com artefatos: Proposta → Comprovante no contrato; NFSe/boleto seguem nas parcelas', async () => {
    const { base, ids } = baseC02C03();
    const dados = await painelDe(base);
    const c02 = dados.contratos.find(c => c.id === ids.c02);
    // Mesma composição feita por lib/financeiro/routes.js quando há artefato persistido.
    c02.documentos = [
        { tipo: 'proposta-aceita', registroId: ids.prop02, anexoId: 'original', rotulo: 'Proposta comercial', nome: 'Proposta_02.pdf', tamanho: 1000, mime: 'application/pdf', visualizavel: true },
        { tipo: 'comprovante', registroId: ids.prop02, anexoId: 'proof', rotulo: 'Comprovante de Contrato', nome: 'Comprovante de Contrato.pdf', tamanho: 900, mime: 'application/pdf', visualizavel: true },
    ];
    const { document } = await executarFinanceiro(dados);
    const detalhe = document.getElementById('fin-det-' + ids.c02);
    const itens = detalhe.querySelector('.financeiro-secao-contrato').querySelectorAll('li.financeiro-documento');
    assert.deepEqual(itens.map(li => li.querySelector('strong').textContent), ['Proposta comercial', 'Comprovante de Contrato']);
    assert.equal(itens[0].querySelector('a').href, `/api/propostas/${ids.prop02}/proposta-aceita`);
    assert.equal(itens[1].querySelector('a').href, `/api/propostas/${ids.prop02}/comprovante`);
    assert.equal(detalhe.querySelectorAll('li.financeiro-parcela li.financeiro-documento').length, 3, 'NFSe/boleto continuam nas parcelas');
});

test('base fictícia completa: N contratos = N cartões; busca por proposta mantém o cartão do contrato', async () => {
    const base = criarBaseFicticia();
    const dados = await painelDe(base);
    const { document } = await executarFinanceiro(dados);
    assert.equal(cartoesDeContrato(document).length, dados.contratos.length);
    assert.equal(dados.contratos.length, 2, 'C105-2026 (5 parcelas) e C118-2026 (2 parcelas) do cliente A');
    const cancelado = cartoesDeContrato(document)[1];
    assert.equal(cancelado.querySelector('.financeiro-contrato-situacao').textContent, 'Contrato cancelado · cobrança em revisão pela ITR');
    assert.equal(cancelado.querySelector('progress'), null, 'contrato cancelado não mostra progresso');
    const busca = document.getElementById('financeiroBusca');
    busca.value = '118';
    busca.dispatchEvent({ type: 'input' });
    const cartoes = cartoesDeContrato(document);
    assert.equal(cartoes.length, 1);
    assert.equal(cartoes[0].getAttribute('data-id'), IDS.contA2);
});

test('proposta aceita sem contrato cadastrado: sem aviso e sem cartão inventado', async () => {
    const { base } = baseC02C03();
    base.tabelas[S.TABELAS.PROPOSTA].push({ id: rid('Prop04'), fields: {
        [P.NUMERO]: '04', [P.STATUS]: 'Aceita', [P.CLIENTE]: [IDS.clienteA], [P.VALOR]: 1000 } });
    const dados = await painelDe(base);
    assert.deepEqual(dados.pendencias.propostasEmPreparacao, [{ numero: '04' }]);
    const { document } = await executarFinanceiro(dados);
    assert.equal(cartoesDeContrato(document).length, 2);
    const avisos = document.getElementById('financeiroAvisos');
    assert.equal(avisos.hidden, true);
    assert.doesNotMatch(avisos.textContent, /Proposta 04 aceita/);
});

test('rota /api/financeiro: artefato congelado do aceite substitui a proposta; artefato de outro CNPJ é ignorado', async () => {
    const express = require('express');
    const { registerFinanceiroRoutes } = require('../lib/financeiro/routes');
    const { base, ids } = baseC02C03();
    const artefatos = new Map([
        [ids.prop02, { cnpj: CNPJ_A, version: 'v1', original_name: 'Proposta_02.pdf', original_pdf: Buffer.alloc(10), comprovante_pdf: Buffer.alloc(20) }],
        [ids.prop03, { cnpj: '99888777000166', version: 'v1', original_name: 'x.pdf', original_pdf: Buffer.alloc(1), comprovante_pdf: Buffer.alloc(1) }],
    ]);
    const app = express();
    registerFinanceiroRoutes(app, {
        service: createFinanceiroService({ airtable: base.airtable }), airtable: base.airtable,
        auth: (req, res, next) => { req.session = { role: 'GeneratedClient', documento: CNPJ_A }; next(); },
        client: (req, res, next) => next(), consume: async () => ({ ok: true }), audit: () => {}, hmac: v => v,
        logger: { warn() {}, error() {} },
        artifactStore: {
            async artifact(id) { return artefatos.get(id) || null; },
            async state(id) { return artefatos.has(id) ? { decision: { state: 'done', status: 'Aceita', snapshot: { version: 'v1' } } } : {}; },
        },
    });
    const servidor = app.listen(0, '127.0.0.1');
    await new Promise(resolve => servidor.once('listening', resolve));
    try {
        const resposta = await fetch(`http://127.0.0.1:${servidor.address().port}/api/financeiro`);
        assert.equal(resposta.status, 200);
        assert.equal(resposta.headers.get('cache-control'), 'no-store');
        const dados = await resposta.json();
        assert.equal(dados.faturas, undefined);
        const c02 = dados.contratos.find(c => c.id === ids.c02);
        assert.deepEqual(c02.documentos.map(d => d.tipo), ['proposta-aceita', 'comprovante']);
        assert.deepEqual(c02.documentos.map(d => d.nome), ['Proposta_02.pdf', 'Comprovante de Contrato.pdf']);
        assert.deepEqual(c02.parcelas.flatMap(p => p.documentos.map(d => d.tipo)), ['nfse', 'nfse', 'boleto'], 'fiscais seguem nas parcelas');
        const c03 = dados.contratos.find(c => c.id === ids.c03);
        assert.deepEqual(c03.documentos.map(d => d.tipo), ['proposta'], 'artefato com CNPJ divergente não é exibido');
    } finally {
        await new Promise(resolve => servidor.close(resolve));
    }
});
