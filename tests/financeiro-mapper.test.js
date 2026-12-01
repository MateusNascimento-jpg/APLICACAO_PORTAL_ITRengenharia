'use strict';

// Regras puras do Financeiro: normalização de valores Airtable, situação
// consolidada por contrato e montagem do JSON público (dados fictícios).

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/financeiro/schema');
const M = require('../lib/financeiro/mapper');
const { rid, aid } = require('./helpers/financeiro-fixtures');

const F = S.STATUS_FATURA;
const C = S.STATUS_CONTRATO;

test('identificação real do Airtable aceita um separador inicial válido sem aceitar ambiguidades', () => {
    for (const [entrada, esperado] of [
        ['- Parcela Entrada', 'Parcela de Entrada'],
        ['- Parcela 2', 'Parcela 2'], ['- Parcela 3', 'Parcela 3'],
        ['- Parcela Única', 'Parcela Única'],
        ['C232 - Parcela Única', 'Parcela Única'],
        ['C113-2026 - Parcela Entrada', 'Parcela de Entrada'],
        ['  – Parcela 02  ', 'Parcela 2'], ['— Parcela Única', 'Parcela Única'],
        ['-- Parcela 2', null], ['-Parcela 2', null], ['- - Parcela 2', null],
        ['- 2', null], ['- C232 - Parcela 2', null], ['- Parcela 2 - Parcela 3', null],
        ['- Parcela 2 e 3', null], ['- Parcela 0', null], ['- Parcela 4/2', null],
        ['- <script>Parcela 2</script>', null], [['- Parcela 2', '- Parcela 3'], null],
    ]) assert.equal(M.identificarParcela(entrada), esperado, String(entrada));
});

test('identificação explícita: entrada, única, número e ambiguidades sem inferência', () => {
    for (const [entrada, esperado] of [
        ['Entrada', 'Parcela de Entrada'], ['C02 - Parcela de Entrada', 'Parcela de Entrada'],
        ['Única', 'Parcela Única'], ['C03 - Parcela única', 'Parcela Única'],
        ['C105-2026 - Parcela 02/4', 'Parcela 2'], ['2', 'Parcela 2'],
        ['C105-2026', null], ['Parcela 2 e 3', null], ['Parcela 0', null],
        ['C105 - 2026', null], ['Parcela 2 - Parcela 3', null],
        [['Entrada', 'Única'], null], ['  PARCELA DE ENTRADA  ', 'Parcela de Entrada'],
        ['Parcela 4/2', null], ['<script>Entrada</script>', null], [null, null],
    ]) assert.equal(M.identificarParcela(entrada), esperado, String(entrada));
});

test('parcelas públicas: identificação, %, valor, status, datas e documentos da própria fatura', async () => {
    const { criarBaseFicticia, IDS, CNPJ_A } = require('./helpers/financeiro-fixtures');
    const { createFinanceiroService } = require('../lib/financeiro/service');
    const base = criarBaseFicticia();
    const primeira = base.registro(S.TABELAS.NOTAS_FISCAIS, IDS.nfA1);
    primeira.fields[S.NOTAS_FISCAIS.PARCELA] = 'Entrada';
    primeira.fields[S.NOTAS_FISCAIS.VENCIMENTO] = '2026-02-30';
    const painel = await createFinanceiroService({ airtable: base.airtable }).carregarPainel(CNPJ_A);
    const contrato = painel.contratos.find(c => c.id === IDS.contA1);
    assert.ok(contrato.parcelas.some(p => p.identificacao === 'Parcela de Entrada' && p.vencimento === null));
    assert.equal(contrato.parcelas.length, 4, 'cancelada excluída; parcela sem anexo permanece');
    assert.deepEqual(contrato.documentos.map(d => d.tipo), ['proposta'], 'NFSe e boleto não ficam soltos no contrato');
    for (const c of painel.contratos) for (const parcela of c.parcelas) {
        assert.deepEqual(Object.keys(parcela).sort(),
            ['dataEmissaoNf', 'dataPagamento', 'documentos', 'identificacao', 'percentual', 'status', 'valor', 'vencimento']);
        for (const doc of parcela.documentos) {
            const origem = base.registro(S.TABELAS.NOTAS_FISCAIS, doc.registroId);
            assert.equal(M.identificarParcela(origem.fields[S.NOTAS_FISCAIS.PARCELA]), parcela.identificacao, 'documento vem da própria parcela');
            assert.equal(doc.rotulo, S.TIPOS_DOCUMENTO[doc.tipo].rotulo);
        }
    }
    const recusada = base.registro(S.TABELAS.NOTAS_FISCAIS, IDS.nfA1);
    recusada.fields[S.NOTAS_FISCAIS.CONTRATO] = [IDS.contB1];
    const outro = await createFinanceiroService({ airtable: base.airtable }).carregarPainel(CNPJ_A);
    assert.ok(!JSON.stringify(outro).includes('Parcela de Entrada'), 'vínculo divergente remove também os novos dados');
});

test('vínculos: aceita string ou { id }, e qualquer item malformado invalida a lista', () => {
    assert.deepEqual(M.linksValidos([rid('A'), { id: rid('B') }]), [rid('A'), rid('B')]);
    assert.deepEqual(M.linksValidos(undefined), []);
    assert.deepEqual(M.linksValidos([rid('A'), rid('A')]), [rid('A')]);
    assert.equal(M.linksValidos([rid('A'), 'recCURTO']), null);
    assert.equal(M.linksValidos([rid('A'), { name: 'Empresa' }]), null);
    assert.equal(M.linksValidos("rec00000000000001' OR TRUE()"), null);
    assert.equal(M.linksValidos('rec00000000000001'), null);
});

test('valores monetários: finitos, não negativos, lookup único; erros de fórmula viram null', () => {
    assert.equal(M.moeda(1500), 1500);
    assert.equal(M.moeda(0), 0);
    assert.equal(M.moeda([4500]), 4500);
    assert.equal(M.moeda([4500, 4500]), 4500);
    assert.equal(M.moeda([4500, 3000]), null, 'lookup divergente não é somado nem escolhido');
    assert.equal(M.moeda(-10), null);
    assert.equal(M.moeda(Number.NaN), null);
    assert.equal(M.moeda(Infinity), null);
    assert.equal(M.moeda(null), null);
    assert.equal(M.moeda('4500'), null);
    assert.equal(M.moeda({ specialValue: 'NaN' }), null);
    assert.equal(M.moeda({ error: '#ERROR!' }), null);
    assert.equal(M.moeda(1333.335), 1333.34);
});

test('prazo em dias: inteiro não negativo; nunca vira data', () => {
    assert.equal(M.dias(30), 30);
    assert.equal(M.dias([15]), 15);
    assert.equal(M.dias(0), 0);
    assert.equal(M.dias(-1), null);
    assert.equal(M.dias(2.5), null);
    assert.equal(M.dias('30'), null);
    assert.equal(M.dias(99999), null);
});

test('datas: AAAA-MM-DD de calendário, sem deslocamento de fuso e sem datas impossíveis', () => {
    assert.equal(M.dataIso('2026-10-05'), '2026-10-05');
    assert.equal(M.dataIso('2026-10-05T00:00:00.000Z'), '2026-10-05');
    assert.equal(M.dataIso('2026-10-05T03:00:00.000-03:00'), '2026-10-05');
    assert.equal(M.dataIso(['2026-11-04T00:00:00.000Z']), '2026-11-04');
    assert.equal(M.dataIso('2026-02-30'), null);
    assert.equal(M.dataIso('05/10/2026'), null);
    assert.equal(M.dataIso({ error: '#ERROR!' }), null);
    assert.equal(M.dataIso(''), null);
});

test('anexos: somente IDs att válidos, URL presente, tipo permitido e sem duplicidade', () => {
    const ok = { id: aid('Ok1'), filename: 'NFSe.pdf', type: 'application/pdf', size: 10, url: 'https://v5.airtableusercontent.com/x' };
    const anexos = M.anexosSeguros([
        ok,
        { ...ok },
        { id: 'attCURTO', filename: 'x.pdf', type: 'application/pdf', url: 'https://v5.airtableusercontent.com/y' },
        { id: aid('SemUrl'), filename: 'x.pdf', type: 'application/pdf' },
        { id: aid('Html'), filename: 'pagina.html', type: 'text/html', url: 'https://v5.airtableusercontent.com/z' },
        { id: aid('Zip'), filename: 'pacote.zip', type: 'application/zip', url: 'https://v5.airtableusercontent.com/w' },
        { id: aid('Xml'), filename: '../../etc/nfse.xml', type: 'text/xml; charset=utf-8', url: 'https://v5.airtableusercontent.com/v' },
        { id: aid('SemNome'), filename: '', type: 'image/png', url: 'https://v5.airtableusercontent.com/u' },
        null,
        'texto',
    ], 'NFSe');
    assert.deepEqual(anexos.map(a => a.id), [aid('Ok1'), aid('Xml'), aid('SemNome')]);
    assert.equal(anexos[1].nome, '.._.._etc_nfse.xml', 'separadores de caminho são neutralizados');
    assert.equal(anexos[1].mime, 'text/xml');
    assert.equal(anexos[2].nome, 'NFSe.png');
    assert.equal(M.anexosSeguros('não é lista', 'NFSe').length, 0);
});

function proposta(id, extra = {}) {
    return { id, numero: id.slice(-3), status: 'Aceita', clienteIds: [rid('Cli')], contratoIds: [], formaPagamento: null, prazoPagamentoDias: 30, valor: null, anexos: [], ...extra };
}
function contrato(id, propostaId, status, parcelaIds = []) {
    return { id, nome: 'C-' + id.slice(-3), status, propostaIds: [propostaId], parcelaIds, prazoPagamentoDias: null };
}
function fatura(id, contratoId, status, extra = {}) {
    return {
        id, parcela: 'Parcela ' + id.slice(-2), contratoIds: [contratoId], status,
        valorParcela: 100, valorPago: null, dataEmissaoNf: null, prazoPagamentoDias: null,
        vencimento: null, dataPagamento: null, nfse: [], boleto: [], ...extra,
    };
}
const SIT = S.SITUACAO_CONTRATO;

test('situação consolidada: precedência Vencido > A Vencer > Aguardando NF > Pago, ignorando parcelas canceladas', () => {
    const c = contrato(rid('C1'), rid('P1'), C.ATIVO);
    const sit = (...status) => M.situacaoContrato(c, status.map((st, i) => fatura(rid('F' + i), c.id, st))).situacao;
    assert.equal(sit(F.PAGO, F.A_VENCER), SIT.A_VENCER, 'uma parcela paga não torna o contrato pago');
    assert.equal(sit(F.PAGO, F.VENCIDO, F.A_VENCER), SIT.VENCIDO);
    assert.equal(sit(F.PAGO, F.AGUARDANDO_NF), SIT.AGUARDANDO_NF);
    assert.equal(sit(F.A_VENCER, F.AGUARDANDO_NF), SIT.A_VENCER);
    assert.equal(sit(F.PAGO, F.PAGO), SIT.PAGO, 'Pago só com todas as aplicáveis pagas');
    assert.equal(sit(F.PAGO, F.CANCELADO), SIT.PAGO, 'parcela cancelada não é aplicável');
    assert.equal(sit(F.AGUARDANDO_NF), SIT.AGUARDANDO_NF);
    assert.equal(sit(F.CANCELADO, F.CANCELADO), SIT.EM_CONFERENCIA, 'sem parcela aplicável não há base para consolidar');
    assert.equal(sit(F.PAGO, null), SIT.EM_CONFERENCIA, 'status fora do enum impede consolidar');
    assert.equal(M.situacaoContrato(c, [fatura(rid('F1'), c.id, F.PAGO)], { parcelasRecusadas: 1 }).situacao, SIT.EM_CONFERENCIA,
        'parcela recusada pelo vínculo poderia estar em aberto: nunca "Pago"');
    assert.equal(M.situacaoContrato({ ...c, parcelasInvalidas: true }, []).situacao, SIT.EM_CONFERENCIA);
});

test('situação consolidada: status do contrato só decide cancelamento e ausência de parcelas', () => {
    const com = (status, ...faturas) => M.situacaoContrato(contrato(rid('C1'), rid('P1'), status),
        faturas.map((st, i) => fatura(rid('F' + i), rid('C1'), st)));
    assert.deepEqual(com(C.CANCELADO, F.PAGO), { situacao: SIT.CANCELADO, revisao: false });
    assert.deepEqual(com(C.CANCELADO, F.PAGO, F.VENCIDO), { situacao: SIT.CANCELADO, revisao: true }, 'cobrança aberta em contrato cancelado fica em revisão');
    assert.deepEqual(com(C.CANCELADO), { situacao: SIT.CANCELADO, revisao: false });
    assert.equal(com(C.ATIVO).situacao, SIT.EM_PREPARACAO, 'contrato ativo sem parcelas: em preparação');
    assert.equal(com(null).situacao, SIT.EM_PREPARACAO);
    assert.equal(com(C.CONCLUIDO).situacao, SIT.EM_CONFERENCIA, 'concluído sem parcelas é inconsistente');
    assert.equal(com(C.INADIMPLENTE).situacao, SIT.EM_CONFERENCIA);
    assert.equal(com(C.INADIMPLENTE, F.A_VENCER).situacao, SIT.A_VENCER, 'status contratual não é misturado ao financeiro');
    assert.equal(com(C.CONCLUIDO, F.PAGO).situacao, SIT.PAGO);
});

test('painel público: um item por contrato, sem URLs, IDs de cliente nem valor pago', () => {
    const anexoNf = { id: aid('Nf'), nome: 'NFSe.pdf', mime: 'application/pdf', tamanho: 5, url: 'https://v5.airtableusercontent.com/segredo' };
    const anexoProp = { id: aid('Prop'), nome: 'Proposta.pdf', mime: 'application/pdf', tamanho: 5, url: 'https://dl.airtable.com/segredo' };
    const p1 = proposta(rid('P1'), { anexos: [anexoProp], contratoIds: [rid('C1')], valor: 9000, formaPagamento: 'Entrada + parcela final' });
    const p2 = proposta(rid('P2'), { contratoIds: [rid('C2')] });
    const p3 = proposta(rid('P3'));
    const ativo = contrato(rid('C1'), p1.id, C.ATIVO, [rid('F1'), rid('F2'), rid('F3')]);
    const semFaturas = contrato(rid('C2'), p2.id, C.ATIVO);
    const painel = M.montarPainel({
        propostas: [p1, p2, p3],
        contratos: [ativo, semFaturas],
        faturas: [
            fatura(rid('F1'), ativo.id, F.PAGO, { nfse: [anexoNf], valorParcela: 3000, dataEmissaoNf: '2026-09-01' }),
            fatura(rid('F2'), ativo.id, F.A_VENCER, { valorParcela: 3000, vencimento: '2026-11-04' }),
            fatura(rid('F3'), ativo.id, F.CANCELADO, { valorParcela: 3000, nfse: [{ ...anexoNf, id: aid('NfCanc') }] }),
        ],
        atualizadoEm: '2026-10-19T12:00:00.000Z',
    });
    const json = JSON.stringify(painel);
    assert.doesNotMatch(json, /airtableusercontent|dl\.airtable\.com|segredo/);
    assert.doesNotMatch(json, new RegExp(rid('Cli')));
    assert.doesNotMatch(json, /"faturas"|"parcela"|valorParcela|valorPago/);
    assert.equal(painel.estado, 'disponivel');
    assert.equal(painel.hoje, '2026-10-19');
    assert.deepEqual(painel.contratos.map(c => c.id), [ativo.id, semFaturas.id]);
    const publico = painel.contratos[0];
    assert.deepEqual(Object.keys(publico).sort(), ['dataAssinatura', 'documentos', 'id', 'nome', 'parcelas', 'prazoPagamentoDias', 'proposta', 'revisao', 'situacao', 'status', 'valorTotal']);
    assert.equal(publico.situacao, SIT.A_VENCER);
    assert.equal(publico.valorTotal, 9000, 'valor total = Valor da Proposta, não soma/parcela');
    assert.equal(publico.prazoPagamentoDias, 30);
    assert.deepEqual(publico.documentos.map(d => d.tipo), ['proposta']);
    assert.deepEqual(publico.parcelas.map(p => p.status), [F.PAGO, F.A_VENCER], 'parcela cancelada não é listada');
    assert.deepEqual(publico.parcelas[0].documentos, [{
        tipo: 'nfse', rotulo: 'Nota fiscal', registroId: rid('F1'), anexoId: aid('Nf'),
        nome: 'NFSe.pdf', mime: 'application/pdf', tamanho: 5, visualizavel: true,
    }]);
    assert.equal(publico.parcelas[1].valor, 3000);
    assert.equal(painel.contratos[1].situacao, SIT.EM_PREPARACAO, 'contrato válido sem NF ainda aparece');
    assert.equal(painel.contratos[1].valorTotal, null, 'sem valor confiável: null (exibido como —)');
    assert.deepEqual(painel.pendencias, { propostasEmPreparacao: [{ numero: p3.numero }], itensEmConferencia: 0 });
});

test('estados da área: contrato visível prevalece; conferência e processamento só sem contratos', () => {
    const p = proposta(rid('P1'), { contratoIds: [rid('C1')] });
    const semContrato = proposta(rid('P9'));
    const montar = (args) => M.montarPainel({ atualizadoEm: null, faturas: [], contratos: [], ...args });

    // proposta aceita sem nenhum contrato cadastrado pela equipe
    const a = montar({ propostas: [semContrato] });
    assert.equal(a.estado, 'processamento');
    assert.equal(a.emProcessamento, true);
    assert.equal(a.contratos.length, 0, 'nenhuma linha inventada');

    // contrato ativo sem parcelas: aparece na lista, em preparação
    const b = montar({ propostas: [p], contratos: [contrato(rid('C1'), p.id, C.ATIVO)] });
    assert.equal(b.estado, 'disponivel');
    assert.equal(b.contratos[0].situacao, SIT.EM_PREPARACAO);

    // contrato com parcela fora do enum: linha visível em conferência
    const c1 = montar({ propostas: [p], contratos: [contrato(rid('C1'), p.id, C.ATIVO, [rid('F1')])], faturas: [fatura(rid('F1'), rid('C1'), null)] });
    assert.equal(c1.estado, 'disponivel');
    assert.equal(c1.contratos[0].situacao, SIT.EM_CONFERENCIA);

    // vínculos recusados pelo serviço e nada para listar
    const c2 = montar({ propostas: [p, semContrato], inconsistencias: 2 });
    assert.equal(c2.estado, 'conferencia', 'vínculos recusados têm prioridade sobre preparação');
    assert.equal(c2.pendencias.itensEmConferencia, 2);
    assert.equal(c2.pendencias.propostasEmPreparacao.length, 1, 'preparação continua informada');
    const invalida = proposta(rid('P8'), { vinculoContratoInvalido: true });
    assert.equal(montar({ propostas: [invalida], inconsistencias: 1 }).estado, 'conferencia');

    // contrato cancelado sem parcelas continua listado como histórico
    const cancelado = montar({ propostas: [p], contratos: [contrato(rid('C1'), p.id, C.CANCELADO)] });
    assert.equal(cancelado.estado, 'disponivel');
    assert.equal(cancelado.contratos[0].situacao, SIT.CANCELADO);

    assert.equal(M.definirEstado({ visiveis: 0, itensEmConferencia: 0, emPreparacao: 0 }), 'vazio');
    assert.equal(M.definirEstado({ visiveis: 1, itensEmConferencia: 5, emPreparacao: 5 }), 'disponivel');

    // Diagnóstico devolve só Record IDs, para log no servidor.
    const diag = M.diagnosticarPainel({
        contratos: [contrato(rid('C1'), p.id, C.CONCLUIDO, [rid('F1')]), contrato(rid('C2'), p.id, C.INADIMPLENTE)],
        faturas: [fatura(rid('F1'), rid('C1'), null)],
    });
    assert.deepEqual(diag, { parcelasNaoClassificadas: [rid('F1')], contratosSemParcelas: [rid('C2')] });
});

test('ordenação de contratos: ordem natural do nome (C2 antes de C10)', () => {
    const ps = ['P1', 'P2', 'P3'].map(x => proposta(rid(x)));
    const cs = [contrato(rid('C1'), ps[0].id, C.ATIVO), contrato(rid('C2'), ps[1].id, C.ATIVO), contrato(rid('C3'), ps[2].id, C.ATIVO)];
    cs[0].nome = 'C10'; cs[1].nome = 'C2'; cs[2].nome = 'C01';
    assert.deepEqual(M.montarPainel({ propostas: ps, contratos: cs, faturas: [] }).contratos.map(c => c.nome), ['C01', 'C2', 'C10']);
});

test('parcela pública: NFSe antes do boleto; data de pagamento só quando paga', () => {
    const doc = sufixo => ({ id: aid(sufixo), nome: sufixo + '.pdf', mime: 'application/pdf', tamanho: 1, url: 'https://v5.airtableusercontent.com/x' });
    const paga = M.parcelaPublica(fatura(rid('F1'), rid('C1'), F.PAGO, {
        percentual: 0.5, dataPagamento: '2026-09-10', nfse: [doc('N1')], boleto: [doc('B1')] }));
    assert.deepEqual(paga.documentos.map(d => d.nome), ['N1.pdf', 'B1.pdf']);
    assert.equal(paga.percentual, 0.5);
    assert.equal(paga.dataPagamento, '2026-09-10');
    assert.doesNotMatch(JSON.stringify(paga), /airtableusercontent|valorPago/);
    const aberta = M.parcelaPublica(fatura(rid('F2'), rid('C1'), F.A_VENCER, { dataPagamento: '2026-09-10' }));
    assert.equal(aberta.dataPagamento, null, 'data de pagamento só com status Pago');
});

test('"A Vencer" com data passada vira "Vencido" (fuso de Brasília); o resto do status do Airtable é mantido', () => {
    const aVencer = fatura(rid('F3'), rid('C1'), F.A_VENCER, { vencimento: '2026-10-30T00:00:00.000Z' });
    assert.equal(M.statusEfetivo(aVencer, '2026-10-30'), F.A_VENCER, 'no dia do vencimento ainda não venceu');
    assert.equal(M.statusEfetivo(aVencer, '2026-10-31'), F.VENCIDO);
    assert.equal(M.statusEfetivo(aVencer, null), F.A_VENCER, 'sem referência de data, mantém o Airtable');
    assert.equal(M.statusEfetivo({ ...aVencer, vencimento: null }, '2026-12-31'), F.A_VENCER);
    for (const status of [F.PAGO, F.AGUARDANDO_NF, F.CANCELADO, null]) {
        assert.equal(M.statusEfetivo({ ...aVencer, status }, '2026-12-31'), status, 'só "A Vencer" é derivado');
    }
    // 01/11 02:00 UTC ainda é 31/10 em Brasília (UTC-3).
    const p = proposta(rid('P1'), { contratoIds: [rid('C1')] });
    const painel = M.montarPainel({
        propostas: [p], contratos: [contrato(rid('C1'), p.id, C.ATIVO, [rid('F3')])],
        faturas: [{ ...aVencer, contratoIds: [rid('C1')] }], atualizadoEm: '2026-11-01T02:00:00.000Z',
    });
    assert.equal(painel.hoje, '2026-10-31');
    assert.equal(painel.contratos[0].parcelas[0].status, F.VENCIDO);
    assert.equal(painel.contratos[0].situacao, SIT.VENCIDO);
});

test('percentual e data de assinatura: só valores válidos do Airtable', () => {
    const pct = valor => M.mapearFatura({ id: rid('F1'), fields: { [S.NOTAS_FISCAIS.PERCENTUAL]: valor } }).percentual;
    assert.equal(pct(0.5), 0.5);
    assert.equal(pct(1), 1);
    assert.equal(pct([0.25]), 0.25, 'lookup com um único valor');
    for (const invalido of [50, -0.1, '50%', null, { error: '#ERROR!' }, Number.NaN, [0.2, 0.3]]) {
        assert.equal(pct(invalido), null, String(invalido));
    }
    const assinatura = valor => M.mapearContrato({ id: rid('C1'), fields: { [S.CONTRATOS.DATA_ASSINATURA]: valor } }).dataAssinatura;
    assert.equal(assinatura('2026-11-20'), '2026-11-20');
    assert.equal(assinatura('2026-02-30'), null);
    assert.equal(assinatura(undefined), null);
});
