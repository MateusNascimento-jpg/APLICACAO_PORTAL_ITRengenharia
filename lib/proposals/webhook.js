'use strict';

// Webhook do Airtable: a base financeira avisa o portal quando um registro muda e o
// portal confere na hora só o que mudou. A varredura a cada 60 s continua como garantia.
// O Airtable desliga webhooks sem renovação em 7 dias; cada renovação dá mais 7.

const ROTA = '/internal/proposals/airtable-webhook';

async function manterWebhook({ api, store, secrets, origin }) {
    return store.withLock('airtable-webhook', async () => {
        const notificationUrl = new URL(ROTA, origin).href;
        const settings = await store.settings();
        const existentes = await api.listar();
        const nosso = settings.webhookSecret
            ? existentes.find(w => w.id === settings.webhookId && w.isHookEnabled !== false)
            : null;
        // Outro webhook para o mesmo endereço não tem chave guardada: os avisos dele não passam na assinatura.
        for (const w of existentes) if (w.notificationUrl === notificationUrl && w !== nosso) await api.apagar(w.id);
        if (nosso) {
            if (nosso.areNotificationsEnabled === false) await api.ativarAvisos(nosso.id);
            await api.renovar(nosso.id);
            return 'renovado';
        }
        const criado = await api.criar(notificationUrl);
        if (!/^ach[A-Za-z0-9]{14}$/.test(criado?.id || '') || !criado.macSecretBase64) throw new Error('WEBHOOK_RESPOSTA_INVALIDA');
        await store.saveWebhook({ webhookId: criado.id, webhookSecret: secrets.seal(criado.macSecretBase64) });
        return 'criado';
    });
}

module.exports = { manterWebhook, ROTA };
