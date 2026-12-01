'use strict';

// Documentos no Financeiro (decisão de 01/12/2026): proposta aceita congelada
// e comprovante ficam no bloco do contrato; NFSe e boleto, no cartão da parcela.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8').replace(/\r\n/g, '\n');

test('Financeiro: cartão por contrato e, em Detalhes, contrato e parcelas em blocos separados', () => {
    const js = read('public/assets/js/financeiro.js');
    const css = read('public/assets/css/financeiro.css');
    assert.match(js, /var lista = el\('ul', 'financeiro-contratos'\)/);
    assert.match(js, /var detalhe = detalhesContrato\(contrato\)/);
    assert.match(js, /lista\.appendChild\(cartaoParcela\(parcela, contrato\)\)/);
    assert.doesNotMatch(js, /financeiro-separador-contratos|el\('table'/);
    assert.match(css, /\.financeiro-contrato \{/);
    assert.match(css, /\.financeiro-parcela \{/);
});

test('Documentos da proposta aceita: versão congelada e comprovante no contrato; NFSe/boleto na parcela', () => {
    const portal = read('public/assets/js/portal.js');
    const finance = read('public/assets/js/financeiro.js');
    const routes = read('lib/financeiro/routes.js');
    assert.match(portal, /p\.temComprovante === true/);
    assert.match(portal, /\/proposta-aceita/);
    assert.match(portal, /\/comprovante/);
    assert.match(portal, /Comprovante de Contrato\.pdf/);
    assert.match(finance, /tipo === 'proposta-aceita'/);
    assert.match(finance, /var ordem = \{'proposta-aceita': 0, proposta: 0, comprovante: 1, nfse: 2, boleto: 3\};/);
    assert.match(routes, /art\.original_pdf\.length/);
    assert.match(routes, /contrato\.documentos = \[\{tipo:'proposta-aceita'/);
    assert.doesNotMatch(routes, /fiscais/, 'NFSe/boleto não voltam para a lista do contrato');
    assert.match(finance, /listaDocumentos\(Array\.isArray\(parcela\.documentos\) \? parcela\.documentos : \[\]/);
});
