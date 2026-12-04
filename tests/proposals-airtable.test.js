'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
Module._load = function (name, parent, main) {
    if (name === './config' && parent.filename.endsWith('finance-airtable.js'))
        return {
            financeAirtable: { baseId: 'appTest', token: 'fake', retries: 3, timeoutMs: 1000 },
        };
    return originalLoad.call(this, name, parent, main);
};
const finance = require('../finance-airtable');
Module._load = originalLoad;
const id = 'recAAAAAAAAAAAAAA';
const client = 'recBBBBBBBBBBBBBB';

test('verificação rápida filtra só propostas alteradas; webhooks usam os endereços da API', async () => {
    const originalFetch = global.fetch;
    const chamadas = [];
    global.fetch = async (url, options = {}) => {
        chamadas.push({ url: new URL(String(url)), method: options.method || 'GET', body: options.body });
        return new Response(JSON.stringify({ records: [], webhooks: [], id: 'achX', macSecretBase64: 'eA==' }));
    };
    try {
        await finance.listarCandidatas(Date.parse('2026-01-01T00:00:00Z'), Date.parse('2026-12-04T12:00:00Z'));
        await finance.listarCandidatas(Date.parse('2026-01-01T00:00:00Z'));
        const destino = 'https://portal.example.test/internal/proposals/airtable-webhook';
        await finance.webhooks.listar();
        await finance.webhooks.criar(destino);
        await finance.webhooks.renovar('achABC');
        await finance.webhooks.ativarAvisos('achABC');
        await finance.webhooks.apagar('achABC');
        const [recente, completa, ...hooks] = chamadas;
        assert.equal(recente.url.searchParams.get('filterByFormula'),
            "AND(IS_AFTER(CREATED_TIME(), DATETIME_PARSE('2026-01-01T00:00:00.000Z')), IS_AFTER(LAST_MODIFIED_TIME(), DATETIME_PARSE('2026-12-04T12:00:00.000Z')))");
        assert.equal(completa.url.searchParams.get('filterByFormula'), "IS_AFTER(CREATED_TIME(), DATETIME_PARSE('2026-01-01T00:00:00.000Z'))");
        assert.deepEqual(hooks.map(c => `${c.method} ${c.url.pathname}`), [
            'GET /v0/bases/appTest/webhooks',
            'POST /v0/bases/appTest/webhooks',
            'POST /v0/bases/appTest/webhooks/achABC/refresh',
            'POST /v0/bases/appTest/webhooks/achABC/enableNotifications',
            'DELETE /v0/bases/appTest/webhooks/achABC',
        ]);
        assert.deepEqual(JSON.parse(hooks[1].body), { notificationUrl: destino, specification: { options: { filters: { dataTypes: ['tableData'] } } } });
        assert.deepEqual(JSON.parse(hooks[3].body), { enable: true });
    } finally {
        global.fetch = originalFetch;
    }
});

test('GET individual não envia fields[]; PDF exige o vínculo atual e nunca volta ao primeiro anexo', async (t) => {
    const originalFetch = global.fetch;
    const calls = [];
    let cnpj = '12345678000190';
    global.fetch = async (url, options) => {
        calls.push({ url, options });
        if (url.includes('tbl8Sw1hYuEvgot8O') && !url.includes('/rec'))
            return Response.json({ records: [{ id: client, fields: { fldb8XcWv0Uooz3Uo: cnpj } }] });
        if (url.includes('tblTzY3Iggkhydke2'))
            return Response.json({
                id,
                fields: {
                    fldauuqhFbHn59uOl: [client],
                    fld2aWLikbuqsoOgZ: [
                        { id: 'attA', filename: 'original.pdf', url: 'https://dl.airtable.com/x' },
                    ],
                },
            });
        return Response.json({
            id: client,
            fields: { fldb8XcWv0Uooz3Uo: cnpj, fldtqo76edbzzQcNz: 'a@example.test' },
        });
    };
    t.after(() => {
        global.fetch = originalFetch;
    });
    const doc = await finance.obterDocumentoProposta(cnpj, id, 'attA');
    assert.equal(doc.nome, 'original.pdf');
    assert.ok(calls.filter((call) => call.url.includes('/rec')).every((call) =>
        !new URL(call.url).searchParams.has('fields[]')));
    assert.equal(await finance.obterDocumentoProposta(cnpj, id, 'removed'), null);
    cnpj = '99999999000199';
    await assert.rejects(
        finance.obterDocumentoProposta('12345678000190', id, 'attA'),
        /PROPOSAL_NOT_FOUND/,
    );
});

test('PATCH status + Feedback1 em uma chamada; timeout de escrita não é repetido', async (t) => {
    const originalFetch = global.fetch;
    let calls = 0;
    let body;
    t.after(() => {
        global.fetch = originalFetch;
    });
    global.fetch = async (_, options) => {
        calls++;
        body = JSON.parse(options.body);
        throw new Error('timeout');
    };
    await assert.rejects(
        finance.atualizarDecisao(id, 'Rejeitada', 'Motivo obrigatório'),
        /timeout/,
    );
    assert.equal(calls, 1);
    assert.deepEqual(body.fields, {
        fldTvIRySPUEG2Mwf: 'Rejeitada',
        fldFMHkwowNMiiPpX: 'Motivo obrigatório',
    });
});
