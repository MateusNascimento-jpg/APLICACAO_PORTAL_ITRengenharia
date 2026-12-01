'use strict';
// Responsável e WhatsApp do comprovante: lidos da tabela Clientes pelo CNPJ.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalModuleLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'dotenv') return { config() { return {}; } };
  return originalModuleLoad.call(this, request, parent, isMain);
};
process.on('exit', () => { Module._load = originalModuleLoad; });

function jsonResponse(body) { return { ok: true, status: 200, async text() { return JSON.stringify(body); } }; }

test('junta os cadastros do mesmo CNPJ sem repetir, ignora outros CNPJs e formata o WhatsApp', async () => {
  Object.assign(process.env, {
    PORTAL_NOTIFICATIONS_URL: 'http://localhost:3001', PORTAL_NOTIFICATIONS_HMAC_SECRET: Buffer.alloc(32, 1).toString('base64'),
    AIRTABLE_TOKEN: 'test-token', AIRTABLE_BASE_ID: 'appTESTBASE12345', DB_HOST: 'localhost', DB_USER: 'test', DB_PASS: 'test', DB_NAME: 'test',
    PORTAL_SECURITY_PEPPER: Buffer.alloc(32, 7).toString('base64'), CLIENT_PASSWORDS_ENABLED: 'false',
  });
  const records = [
    { id: `rec${'A'.repeat(14)}`, fields: { CNPJ: '12.345.678/0001-90', 'Nome Contato Cliente ': ' Maria Souza ', 'WhatsApp do Cliente': '5561981702746;61 99564-8450' } },
    { id: `rec${'B'.repeat(14)}`, fields: { CNPJ: '12345678000190', 'Nome Contato Cliente ': 'Maria Souza', 'WhatsApp do Cliente': '+55 (61) 98170-2746' } },
    { id: `rec${'C'.repeat(14)}`, fields: { CNPJ: '99999999000199', 'Nome Contato Cliente ': 'Outra Pessoa', 'WhatsApp do Cliente': '5511900000000' } },
    { id: `rec${'D'.repeat(14)}`, fields: { CNPJ: '11111111000111' } },
  ];
  const anterior = global.fetch;
  global.fetch = async () => jsonResponse({ records });
  try {
    for (const rel of ['../config', '../lib/client-scope', '../airtable']) delete require.cache[require.resolve(rel)];
    const { buscarContatoContrato } = require('../airtable');
    assert.deepEqual(await buscarContatoContrato('12345678000190'), { responsavel: 'Maria Souza', whatsapp: '+55 61 98170-2746, +55 61 99564-8450' });
    assert.deepEqual(await buscarContatoContrato('11111111000111'), { responsavel: null, whatsapp: null });
    assert.equal(await buscarContatoContrato('00000000000000'), null);
  } finally { global.fetch = anterior; }
});
