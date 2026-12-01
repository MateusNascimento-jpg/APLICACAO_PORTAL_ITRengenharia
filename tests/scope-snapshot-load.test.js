'use strict';
// Carga do snapshot de escopo: só os campos usados e 4 faixas disjuntas de Record ID
// lidas em paralelo, com volta à leitura completa se o Airtable recusar a otimizada.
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
  });
}
function freshApi() {
  for (const rel of ['../config', '../lib/client-scope', '../airtable']) delete require.cache[require.resolve(rel)];
  return require('../airtable');
}
const CLIENTE = `rec${'A'.repeat(14)}`;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
// Um ensaio por caractere possível na 4ª posição do Record ID.
const works = [...BASE62].map((c, i) => ({
  id: `rec${c}${String(i).padStart(13, '0')}`, createdTime: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
  fields: { Cliente: [CLIENTE], 'ID Trabalho': `Cli_${c}`, 'Status Cliente': 'Amostra Recebida', 'Fotos': [{ id: 'att1', filename: 'grande.jpg' }] },
}));
const clients = [{ id: CLIENTE, fields: { CNPJ: '12345678000190', 'ID Cliente': 'Cli', 'Sigla Cliente': 'CL' } }];

// Simula o Airtable: aplica REGEX_MATCH(RECORD_ID(), '^rec[...]') e devolve só os campos pedidos.
function airtableSimulado(chamadas, { recusarOtimizada = false } = {}) {
  return async url => {
    const u = new URL(String(url));
    const tabela = decodeURIComponent(u.pathname).split('/').pop();
    if (tabela === 'tblkQxQ6q7cBKXZ3C') return jsonResponse({ records: clients });
    if (tabela !== 'tblJAP4Av9sWm8SmL') return jsonResponse({ records: [] });
    const campos = u.searchParams.getAll('fields[]');
    const formula = u.searchParams.get('filterByFormula');
    chamadas.push({ campos, formula });
    if (recusarOtimizada && campos.length) return jsonResponse({ error: { type: 'UNKNOWN_FIELD_NAME', message: 'Unknown field name: "X"' } }, 422);
    let lista = works;
    if (formula) {
      const faixa = /REGEX_MATCH\(RECORD_ID\(\), '\^rec\[([^\]]+)\]'\)/.exec(formula);
      assert.ok(faixa, `fórmula inesperada: ${formula}`);
      const re = new RegExp(`^rec[${faixa[1]}]`);
      lista = works.filter(w => re.test(w.id));
    }
    const records = lista.map(w => ({ ...w, fields: campos.length ? Object.fromEntries(Object.entries(w.fields).filter(([k]) => campos.includes(k))) : w.fields }));
    return jsonResponse({ records });
  };
}

test('snapshot pede só os campos usados e cobre os 62 caracteres em 4 faixas sem repetir', async () => {
  env(); const anterior = global.fetch; const chamadas = [];
  global.fetch = airtableSimulado(chamadas);
  try {
    const api = freshApi();
    const r = await api.buscarTrabalhosDoCliente(CLIENTE, null, 'todos', 3);
    assert.equal(chamadas.length, 4, 'uma leitura por faixa');
    for (const c of chamadas) {
      assert.ok(c.formula, 'cada leitura filtra uma faixa');
      assert.ok(c.campos.includes('Cliente') && c.campos.includes('Relatórios_Aprovados') && c.campos.includes('ID Trabalho'));
      assert.ok(!c.campos.includes('Fotos'), 'campos pesados que a tela não usa ficam de fora');
    }
    assert.equal(r.trabalhos.length, BASE62.length, 'todos os ensaios, nenhum perdido');
    assert.equal(new Set(r.trabalhos.map(t => t.id)).size, BASE62.length, 'nenhum ensaio repetido');
  } finally { global.fetch = anterior; }
});

test('se o Airtable recusar a leitura otimizada, volta à leitura completa', async () => {
  env(); const anterior = global.fetch; const chamadas = [];
  global.fetch = airtableSimulado(chamadas, { recusarOtimizada: true });
  try {
    const api = freshApi();
    const r = await api.buscarTrabalhosDoCliente(CLIENTE, null, 'todos', 3);
    assert.equal(r.trabalhos.length, BASE62.length);
    const completa = chamadas.filter(c => !c.campos.length && !c.formula);
    assert.equal(completa.length, 1, 'uma leitura completa como antes');
  } finally { global.fetch = anterior; }
});
