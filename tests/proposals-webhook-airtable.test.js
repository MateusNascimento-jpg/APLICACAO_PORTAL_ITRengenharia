'use strict';
// Webhook do Airtable: o portal cria e renova o próprio webhook, e cada aviso
// dispara uma verificação rápida só do que mudou. A varredura de 60 s continua.
const test = require('node:test');
const assert = require('node:assert/strict');
const { manterWebhook, ROTA } = require('../lib/proposals/webhook');
const { createWorker } = require('../lib/proposals/worker');
const { createSecrets } = require('../lib/proposals/crypto');
const { memoryStore } = require('./helpers/proposals-memory');

const secrets = createSecrets(Buffer.alloc(32, 4).toString('base64'));
const origin = 'https://portal.example.test';
const url = origin + ROTA;

function apiFalsa(existentes) {
    const chamadas = [];
    let n = 0;
    return {
        chamadas,
        existentes,
        listar: async () => { chamadas.push('listar'); return structuredClone(existentes); },
        criar: async (notificationUrl) => {
            chamadas.push(`criar ${notificationUrl}`);
            const novo = { id: `achNOVO${String(++n).padStart(10, '0')}`, notificationUrl, isHookEnabled: true, areNotificationsEnabled: true };
            existentes.push(novo);
            return { id: novo.id, macSecretBase64: Buffer.alloc(32, n).toString('base64'), expirationTime: '2026-12-11T00:00:00.000Z' };
        },
        renovar: async (id) => { chamadas.push(`renovar ${id}`); return { expirationTime: '2026-12-11T00:00:00.000Z' }; },
        ativarAvisos: async (id) => { chamadas.push(`ativar ${id}`); },
        apagar: async (id) => { chamadas.push(`apagar ${id}`); existentes.splice(existentes.findIndex(w => w.id === id), 1); },
    };
}

test('webhook: cria um só, guarda a chave lacrada, renova, reativa avisos e recria se expirar', async () => {
    const store = memoryStore();
    const api = apiFalsa([
        { id: 'achAVULSO00000001', notificationUrl: url, isHookEnabled: true },
        { id: 'achOUTRO000000001', notificationUrl: 'https://outro.example.test/x', isHookEnabled: true },
    ]);
    const manter = () => { api.chamadas.length = 0; return manterWebhook({ api, store, secrets, origin }); };

    assert.equal(await manter(), 'criado');
    assert.deepEqual(api.chamadas, ['listar', 'apagar achAVULSO00000001', `criar ${url}`], 'avulso sem chave guardada sai');
    assert.equal(store.config.webhookId, 'achNOVO0000000001');
    assert.equal(secrets.open(store.config.webhookSecret), Buffer.alloc(32, 1).toString('base64'));
    assert.ok(api.existentes.some(w => w.id === 'achOUTRO000000001'), 'webhook de outro endereço fica');

    assert.equal(await manter(), 'renovado');
    assert.deepEqual(api.chamadas, ['listar', 'renovar achNOVO0000000001']);

    api.existentes.find(w => w.id === 'achNOVO0000000001').areNotificationsEnabled = false;
    await manter();
    assert.deepEqual(api.chamadas, ['listar', 'ativar achNOVO0000000001', 'renovar achNOVO0000000001']);

    api.existentes.find(w => w.id === 'achNOVO0000000001').isHookEnabled = false;
    assert.equal(await manter(), 'criado');
    assert.deepEqual(api.chamadas, ['listar', 'apagar achNOVO0000000001', `criar ${url}`]);
    assert.equal(store.config.webhookId, 'achNOVO0000000002');
});

test('aviso do Airtable: verificação rápida só do que mudou; sem permissão de webhook, a de 60 s continua', async () => {
    const store = memoryStore();
    Object.assign(store, { due: async () => [], applying: async () => [], cleanup: async () => {} });
    const consultas = [];
    const avisos = [];
    const worker = createWorker({
        store, secrets, secret: 'x', notificationUrl: 'https://notifications.example.test', origin,
        service: { active: async () => ({ enabled: true, cutoff: 1 }), publish: async () => {}, reconcile: async () => {} },
        airtable: {
            listarCandidatas: async (cutoff, desde) => { consultas.push(desde ? ['recente', desde] : ['completa']); return []; },
            webhooks: { listar: async () => { throw Object.assign(new Error('sem escopo'), { status: 403 }); } },
        },
        invoiceNotifications: { scan: async (s, desde) => { consultas.push([desde ? 'nf-recente' : 'nf-completa']); } },
        logger: { warn: m => avisos.push(m), info() {} },
    });
    const esperar = async (n) => { for (let i = 0; i < 200 && consultas.length < n; i++) await new Promise(r => setTimeout(r, 5)); };
    try {
        worker.start();
        await esperar(2);
        assert.deepEqual(consultas.map(c => c[0]), ['completa', 'nf-completa']);
        const antes = Date.now();
        worker.rescan();
        await esperar(4);
        assert.deepEqual(consultas.slice(2).map(c => c[0]), ['recente', 'nf-recente'], 'aviso não refaz a varredura completa');
        const janela = antes - consultas[2][1];
        assert.ok(janela >= 599000 && janela <= 601000, `janela de 10 min (${janela} ms)`);
        await new Promise(r => setTimeout(r, 20));
        assert.ok(avisos.some(m => m.includes('Webhook do Airtable indisponível (HTTP 403)')), 'falta de escopo vira aviso, sem derrubar nada');
    } finally {
        await worker.stop();
    }
});
