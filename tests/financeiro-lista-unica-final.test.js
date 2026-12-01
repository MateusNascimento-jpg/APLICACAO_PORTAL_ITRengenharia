'use strict';

// Decisão de 01/12/2026 (substitui a tabela de 24/10, ADR-002/003): UM cartão
// por contrato; parcelas só dentro de "Detalhes", cada uma no próprio cartão.
// Estes contratos estáticos impedem a volta da tabela por parcela; o
// comportamento é exercitado em financeiro-contrato-unico.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');

test('Financeiro: um cartão por contrato, sem abas ou filtros; parcelas só dentro de Detalhes', () => {
    const js = read('public/assets/js/financeiro.js');
    const css = read('public/assets/css/financeiro.css');
    assert.match(js, /contratos\.forEach\(function \(contrato\) \{ lista\.appendChild\(cartaoContrato\(contrato\)\); \}\);/);
    assert.match(js, /estado\.abertas = new Set\(\);/, 'Detalhes começam recolhidos');
    assert.match(js, /detalhe\.hidden = !aberto;/);
    assert.doesNotMatch(js, /linhasFatura|detalhesFatura|dados\.faturas|financeiroAbas/);
    assert.doesNotMatch(js, /el\('table'|el\('tr'|financeiro-separador-contratos/, 'sem a tabela antiga');
    assert.match(css, /\.financeiro-parcelas \{[^}]*grid-template-columns: repeat\(auto-fill/);
    assert.doesNotMatch(css, /\.financeiro-aba\b|fin-c-/);
});

test('Proposta aceita mostra versão preservada + comprovante em uma única seção', () => {
    const js = read('public/assets/js/portal.js');
    const start = js.indexOf('function documentosProposta(p){');
    const end = js.indexOf('function blocoAceiteProposta', start);
    const bloco = js.slice(start, end);
    assert.match(bloco, /aceitoComProva/);
    assert.match(bloco, /proposta-aceita/);
    assert.match(bloco, /Comprovante de Contrato\.pdf/);
    assert.ok(bloco.indexOf("'/proposta-aceita'") < bloco.indexOf("'/comprovante'"));
    assert.equal((bloco.match(/proposta-documento-destaque/g) || []).length >= 1, true);
});
