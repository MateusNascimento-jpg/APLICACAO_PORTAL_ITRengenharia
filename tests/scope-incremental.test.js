'use strict';
// Atualização do snapshot de escopo em segundo plano: só o que mudou (LAST_MODIFIED_TIME),
// recarga completa periódica, e falha mantendo a cópia atual.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalModuleLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'dotenv') return { config() { return {}; } };
  return originalModuleLoad.call(this, request, parent, isMain);
};
process.on('exit', () => { Module._load = originalModuleLoad; });

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); } };
}
function env() {
  Object.assign(process.env, {
    PORTAL_NOTIFICATIONS_URL: 'http://localhost:3001', PORTAL_NOTIFICATIONS_HMAC_SECRET: Buffer.alloc(32, 1).toString('base64'),
    AIRTABLE_TOKEN: 'test-token', AIRTABLE_BASE_ID: 'appTESTBASE12345', DB_HOST: 'localhost', DB_USER: 'test', DB_PASS: 'test', DB_NAME: 'test',
    PORTAL_SECURITY_PEPPER: Buffer.alloc(32, 7).toString('base64'), CLIENT_PASSWORDS_ENABLED: 'false', PORTAL_SCOPE_PAGE_PACE_MS: '120',
    PORTAL_SCOPE_FULL_REFRESH_MS: '10800000',
  });
}
function freshApi() {
  for (const rel of ['../config', '../lib/client-scope', '../airtable']) delete require.cache[require.resolve(rel)];
  return require('../airtable');
}
const A = `rec${'A'.repeat(14)}`, B = `rec${'B'.repeat(14)}`;
const W1 = `rec1${'1'.repeat(13)}`, W2 = `recG${'2'.repeat(13)}`, W3 = `recm${'3'.repeat(13)}`;
const work = (id, cliente, status = 'Amostra Recebida') => ({ id, createdTime: '2026-11-01T12:00:00.000Z', fields: { Cliente: [cliente], 'ID Trabalho': `X_${id.slice(3, 6)}`, 'Status Cliente': status } });
const clients = [
  { id: A, fields: { CNPJ: '11111111000111', 'ID Cliente': 'Cliente A', 'Sigla Cliente': 'AAA' } },
  { id: B, fields: { CNPJ: '22222222000122', 'ID Cliente': 'Cliente B', 'Sigla Cliente': 'BBB' } },
];

// Airtable simulado: faixas de Record ID, consulta "alterados desde" e leitura completa.
function airtable(estado) {
  return async url => {
    const u = new URL(String(url));
    const tabela = decodeURIComponent(u.pathname).split('/').pop();
    if (tabela === 'tblkQxQ6q7cBKXZ3C') { estado.chamadas.push('clientes'); return jsonResponse({ records: clients }); }
    if (tabela !== 'tblJAP4Av9sWm8SmL') return jsonResponse({ records: [] });
    const formula = u.searchParams.get('filterByFormula') || '';
    if (formula.includes('LAST_MODIFIED_TIME()')) {
      estado.chamadas.push({ tipo: 'alterados', formula, campos: u.searchParams.getAll('fields[]') });
      if (estado.falharIncremental) return jsonResponse({ error: { type: 'INVALID_FILTER_BY_FORMULA' } }, 422);
      return jsonResponse({ records: estado.alterados });
    }
    const faixa = /'\^rec\[([^\]]+)\]'/.exec(formula);
    estado.chamadas.push(faixa ? 'faixa' : 'completa');
    const lista = faixa ? estado.works.filter(w => new RegExp(`^rec[${faixa[1]}]`).test(w.id)) : estado.works;
    return jsonResponse({ records: lista });
  };
}
const ids = r => r.trabalhos.map(t => t.id).sort();

test('atualização em segundo plano busca só o que mudou e junta na cópia', async () => {
  env(); const anterior = global.fetch;
  const estado = { chamadas: [], works: [work(W1, A), work(W2, A)], alterados: [] };
  global.fetch = airtable(estado);
  try {
    const api = freshApi();
    assert.deepEqual(ids(await api.buscarTrabalhosDoCliente(A, null, 'todos', 3)), [W1, W2].sort());
    estado.chamadas.length = 0;
    estado.alterados = [work(W2, A, 'Ensaio em Andamento'), work(W3, A)];
    await api.atualizarEscopoEmSegundoPlano();
    const alt = estado.chamadas.filter(c => c.tipo === 'alterados');
    assert.equal(alt.length, 1, 'uma consulta só do que mudou');
    assert.ok(!estado.chamadas.includes('faixa') && !estado.chamadas.includes('completa'), 'sem recarga completa');
    assert.ok(alt[0].campos.includes('Cliente') && alt[0].campos.includes('Status Cliente'), 'mesmos campos do snapshot');
    const r = await api.buscarTrabalhosDoCliente(A, null, 'todos', 3);
    assert.deepEqual(ids(r), [W1, W2, W3].sort(), 'novo entra, antigos ficam');
    assert.equal(r.trabalhos.find(t => t.id === W2).status_cliente, 'Ensaio em Andamento', 'alterado é atualizado');
  } finally { global.fetch = anterior; }
});

test('última alteração: mudança em campo visível é detectada na leitura; URL de anexo que muda sozinha não conta', async (t) => {
  env(); const anterior = global.fetch;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T12:00:00.000Z') });
  const pdf = url => [{ id: 'attPDF', filename: 'r.pdf', url }];
  const w1 = { ...work(W1, A), fields: { ...work(W1, A).fields, 'Relatórios': pdf('https://dl.airtable.com/v1') } };
  const estado = { chamadas: [], works: [w1, work(W2, A)], alterados: [] };
  global.fetch = airtable(estado);
  try {
    const api = freshApi();
    const ultima = async () => (await api.buscarTrabalhosDoCliente(A, null, 'todos', 3)).ultima_alteracao;
    assert.equal(await ultima(), '2026-11-01T12:00:00.000Z', 'sem mudança: criação mais recente');
    t.mock.timers.tick(240000);
    estado.alterados = [{ ...w1, fields: { ...w1.fields, 'Relatórios': pdf('https://dl.airtable.com/v2') } }];
    await api.atualizarEscopoEmSegundoPlano();
    assert.equal(await ultima(), '2026-11-01T12:00:00.000Z', 'só a URL temporária do anexo mudou');
    t.mock.timers.tick(240000);
    estado.alterados = [{ ...w1, fields: { ...w1.fields, 'Status Cliente': 'Ensaio em Andamento' } }];
    await api.atualizarEscopoEmSegundoPlano();
    assert.equal(await ultima(), '2026-11-01T12:00:00.000Z', 'fórmula/lookup não vira hora detectada (status tem campo próprio)');
    t.mock.timers.tick(240000);
    estado.alterados = [{ ...w1, fields: { ...w1.fields, 'Aprovação': 'Aprovado' } }];
    await api.atualizarEscopoEmSegundoPlano();
    assert.equal(await ultima(), '2026-12-01T12:12:00.000Z', 'aprovação detectada na leitura das 12:12');
  } finally { global.fetch = anterior; }
});

test('ensaio que troca de cliente sai do escopo antigo na atualização seguinte', async () => {
  env(); const anterior = global.fetch;
  const estado = { chamadas: [], works: [work(W1, A)], alterados: [] };
  global.fetch = airtable(estado);
  try {
    const api = freshApi();
    assert.equal(await api.temTrabalhosAutorizados(A), true);
    estado.alterados = [work(W1, B)];
    await api.atualizarEscopoEmSegundoPlano();
    assert.equal(await api.temTrabalhosAutorizados(A), false, 'cliente antigo não vê mais');
    assert.deepEqual(ids(await api.buscarTrabalhosDoCliente(B, null, 'todos', 3)), [W1], 'cliente novo vê');
  } finally { global.fetch = anterior; }
});

test('falha na atualização mantém a cópia atual sem lançar erro', async () => {
  env(); const anterior = global.fetch;
  const estado = { chamadas: [], works: [work(W1, A), work(W2, A)], alterados: [], falharIncremental: true };
  global.fetch = airtable(estado);
  const aviso = console.warn; console.warn = () => {};
  try {
    const api = freshApi();
    await api.buscarTrabalhosDoCliente(A, null, 'todos', 3);
    await api.atualizarEscopoEmSegundoPlano();
    assert.deepEqual(ids(await api.buscarTrabalhosDoCliente(A, null, 'todos', 3)), [W1, W2].sort());
  } finally { global.fetch = anterior; console.warn = aviso; }
});

test('depois do intervalo de recarga completa, a atualização relê tudo', async (t) => {
  env(); const anterior = global.fetch;
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T12:00:00.000Z') });
  const estado = { chamadas: [], works: [work(W1, A)], alterados: [] };
  global.fetch = airtable(estado);
  try {
    const api = freshApi();
    await api.buscarTrabalhosDoCliente(A, null, 'todos', 3);
    estado.chamadas.length = 0;
    t.mock.timers.tick(10800000 + 1000);
    await api.atualizarEscopoEmSegundoPlano();
    assert.equal(estado.chamadas.filter(c => c === 'faixa').length, 4, 'recarga completa em 4 faixas');
    assert.equal(estado.chamadas.filter(c => c.tipo === 'alterados').length, 0);
  } finally { global.fetch = anterior; }
});
