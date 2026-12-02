/* =========================================================================
   FINANCEIRO — um cartão por contrato (somente consulta)
   Usa somente /api/financeiro e o proxy autenticado de documentos. Nada aqui
   decide autorização: o servidor filtra por CNPJ e entrega cada contrato com
   as parcelas dele (percentual, valor, status, datas e documentos da parcela).
   O cartão resume o contrato; "Detalhes" abre o contrato e cada parcela em
   blocos separados. Todo texto vindo da API entra no DOM por textContent
   (nunca innerHTML).
   Depende de portal.js: NAVEGACAO_ATUAL, ocultarViewsPortal, limparNavAtiva,
   ativarViewInicial e aplicarIcones.
   ========================================================================= */
(function () {
  'use strict';

  var painel = document.getElementById('painelFinanceiro');
  var nav = document.getElementById('navFinanceiro');
  if (!painel || !nav) return;

  // Sem cache de dados financeiros no navegador: cada abertura consulta a API.
  var TIMEOUT_MS = 30000;
  var TEXTO_PROCESSAMENTO = 'Sua proposta foi aceita. As informações do contrato e das respectivas faturas estarão disponíveis nesta área após o processamento comercial.';
  var TEXTO_ERRO = 'Não foi possível carregar suas informações financeiras. Tente novamente em instantes.';
  var TEXTO_INDISPONIVEL = 'As informações financeiras não estão disponíveis para esta conta.';
  var TEXTO_CONFERENCIA = 'Algumas informações financeiras estão em conferência pela ITR e aparecerão nesta área assim que forem confirmadas.';
  var TEXTO_SEM_CONTRATOS = 'Nenhum contrato disponível no momento.';
  var ESTADOS = ['disponivel', 'conferencia', 'processamento', 'vazio'];
  var TEXTO_SEM_DOCUMENTOS = 'Ainda não há documentos anexados.';
  var TEXTO_SEM_DOCUMENTOS_NF = 'A nota fiscal e o boleto aparecem aqui depois que a NF for emitida.';

  // Status de cada parcela (servidor: mapper.statusEfetivo, que já troca
  // "A Vencer" com data passada por "Vencido") e estados de contrato sem base
  // segura para resumo (servidor: mapper.situacaoContrato).
  var STATUS = { AGUARDANDO: 'Aguardando Emissão da NF', A_VENCER: 'A Vencer', VENCIDO: 'Vencido', PAGO: 'Pago' };
  var SITUACAO = { CANCELADO: 'Cancelado', CONFERENCIA: 'Em conferência' };
  // Texto e ícone sempre juntos; a cor da classe é só apoio.
  var VISUAL_STATUS = {};
  VISUAL_STATUS[STATUS.PAGO] = { classe: 'pago', icone: 'circle-check' };
  VISUAL_STATUS[STATUS.VENCIDO] = { classe: 'vencido', icone: 'clock-x' };
  VISUAL_STATUS[STATUS.A_VENCER] = { classe: 'a-vencer', icone: 'calendar-clock' };
  VISUAL_STATUS[STATUS.AGUARDANDO] = { classe: 'aguardando', icone: 'hourglass' };

  var estado = {
    dados: null,
    emVoo: null,
    abertas: new Set(),
    busca: ''
  };

  function $(id) { return document.getElementById(id); }

  /* ---- Formatação (pt-BR, BRL, datas de calendário sem fuso) ---- */
  var formatoMoeda = null;
  try { formatoMoeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 }); } catch (_) {}
  function moeda(valor) {
    if (typeof valor !== 'number' || !isFinite(valor) || valor < 0) return '—';
    return formatoMoeda ? formatoMoeda.format(valor) : 'R$ ' + valor.toFixed(2).replace('.', ',');
  }
  var formatoPercentual = null;
  try { formatoPercentual = new Intl.NumberFormat('pt-BR', { style: 'percent', maximumFractionDigits: 2 }); } catch (_) {}
  // Percentual chega como fração (0,5 = 50%).
  function percentual(fracao) {
    if (typeof fracao !== 'number' || !isFinite(fracao) || fracao < 0 || fracao > 1) return null;
    return formatoPercentual ? formatoPercentual.format(fracao) : Math.round(fracao * 100) + '%';
  }
  function dataBR(iso) {
    var partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    return partes ? partes[3] + '/' + partes[2] + '/' + partes[1] : null;
  }
  // Prazo é duração contratual (dias após a NF), nunca uma data de vencimento.
  function textoPrazo(dias) {
    if (typeof dias !== 'number' || dias < 0 || dias % 1 !== 0) return '—';
    return (dias === 1 ? '1 dia' : dias + ' dias') + ' após a emissão da NF';
  }
  function textoTamanho(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return '';
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
  }
  function normalizarBusca(texto) {
    return String(texto == null ? '' : texto).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  }

  /* ---- Rótulos derivados (sem inventar dados) ---- */
  function nomeContrato(contrato) {
    if (!contrato) return '—';
    if (contrato.nome) return contrato.nome;
    var numero = contrato.proposta && contrato.proposta.numero;
    return numero ? 'Contrato da proposta ' + numero : 'Contrato';
  }
  function condicaoPagamento(contrato) {
    return (contrato && contrato.proposta && contrato.proposta.formaPagamento) || '—';
  }

  /* ---- Construção de DOM sem innerHTML para dados externos ---- */
  function el(tag, classe, texto) {
    var no = document.createElement(tag);
    if (classe) no.className = classe;
    if (texto != null) no.textContent = texto;
    return no;
  }
  function icone(nome) {
    var i = el('i', 'ti ti-' + nome);
    i.setAttribute('aria-hidden', 'true');
    return i;
  }
  function botao(classe, texto, acao) {
    var b = el('button', classe, texto);
    b.type = 'button';
    if (acao) b.setAttribute('data-acao', acao);
    return b;
  }
  function converterIcones(raiz) {
    if (typeof aplicarIcones === 'function') aplicarIcones(raiz);
  }

  /* ---- Parcelas: status, resumo e esclarecimentos (sem inventar dados) ---- */
  function parcelasDe(contrato) {
    return (Array.isArray(contrato.parcelas) ? contrato.parcelas : []).filter(function (p) {
      return p && typeof p === 'object' && Object.prototype.hasOwnProperty.call(VISUAL_STATUS, p.status);
    });
  }
  function nomeParcela(parcela) {
    return parcela.identificacao || 'Parcela não identificada';
  }
  function textoStatusParcela(parcela) {
    var vencimento = dataBR(parcela.vencimento);
    if (parcela.status === STATUS.PAGO) {
      var pagoEm = dataBR(parcela.dataPagamento);
      return pagoEm ? 'Pago em ' + pagoEm : 'Pago';
    }
    if (parcela.status === STATUS.VENCIDO) return vencimento ? 'Vencida em ' + vencimento : 'Vencida';
    if (parcela.status === STATUS.A_VENCER) {
      if (!vencimento) return 'A vencer';
      return parcela.vencimento === estado.dados.hoje ? 'Vence hoje (' + vencimento + ')' : 'Vence em ' + vencimento;
    }
    return 'Aguardando emissão da NF';
  }
  function seloStatus(parcela) {
    var visual = VISUAL_STATUS[parcela.status];
    var selo = el('span', 'financeiro-selo ' + visual.classe);
    selo.appendChild(icone(visual.icone));
    selo.appendChild(el('span', null, textoStatusParcela(parcela)));
    return selo;
  }
  // De onde vem o vencimento: data de emissão da NF + prazo do contrato.
  function notaParcela(parcela, prazo) {
    var dias = typeof prazo === 'number' && prazo >= 0 && prazo % 1 === 0 ? (prazo === 1 ? '1 dia' : prazo + ' dias') : null;
    if (parcela.status === STATUS.AGUARDANDO) return dias ? 'Vence ' + dias + ' após a emissão da NF.' : null;
    var emissao = dataBR(parcela.dataEmissaoNf);
    if (!emissao) return null;
    return 'NF emitida em ' + emissao + (dias ? ' · prazo de ' + dias : '');
  }
  // Soma um campo numérico; null quando falta em alguma parcela.
  function somar(parcelas, campo) {
    var total = 0;
    for (var i = 0; i < parcelas.length; i += 1) {
      var valor = parcelas[i][campo];
      if (typeof valor !== 'number' || !isFinite(valor)) return null;
      total += valor;
    }
    return Math.round(total * 10000) / 10000;
  }
  // "Pago" vem do status e do valor de cada parcela: nunca do valor pago (que
  // pode ter retenção de impostos) nem dos totais do Airtable.
  function resumoParcelas(contrato) {
    var parcelas = parcelasDe(contrato);
    var pagas = parcelas.filter(function (p) { return p.status === STATUS.PAGO; });
    var valorPago = somar(pagas, 'valor');
    var fracao = somar(parcelas, 'percentual') === 1 ? somar(pagas, 'percentual') : null;
    if (fracao === null && valorPago !== null && typeof contrato.valorTotal === 'number' && contrato.valorTotal > 0) {
      fracao = Math.min(1, valorPago / contrato.valorTotal);
    }
    return {
      total: parcelas.length,
      pagas: pagas.length,
      valorPago: valorPago,
      fracao: fracao,
      vencidas: parcelas.filter(function (p) { return p.status === STATUS.VENCIDO; }),
      proxima: parcelas.filter(function (p) { return p.status === STATUS.A_VENCER || p.status === STATUS.AGUARDANDO; })[0] || null
    };
  }
  // "50% + 50%" na ordem das parcelas; só quando todas têm percentual.
  function divisaoPercentual(contrato) {
    var textos = parcelasDe(contrato).map(function (p) { return percentual(p.percentual); });
    return textos.length && textos.every(Boolean) ? textos.join(' + ') : null;
  }
  function inicioMinusculo(texto) {
    return texto.charAt(0).toLowerCase() + texto.slice(1);
  }
  // Linha do cartão: fatos no lugar de uma palavra de "Situação".
  function linhaSituacao(contrato, resumo) {
    var classe = 'pago';
    var nomeIcone = 'circle-check';
    var texto = 'Todas as parcelas pagas';
    if (contrato.situacao === SITUACAO.CANCELADO) {
      classe = 'cancelado'; nomeIcone = 'circle-x';
      texto = 'Contrato cancelado' + (contrato.revisao ? ' · cobrança em revisão pela ITR' : '');
    } else if (contrato.situacao === SITUACAO.CONFERENCIA) {
      classe = 'revisao'; nomeIcone = 'clipboard-text'; texto = 'Informações em conferência pela ITR';
    } else if (!resumo.total) {
      classe = 'aguardando'; nomeIcone = 'hourglass'; texto = 'Parcelas em preparação pela ITR';
    } else if (resumo.vencidas.length) {
      classe = 'vencido'; nomeIcone = 'clock-x';
      texto = resumo.vencidas.length === 1
        ? nomeParcela(resumo.vencidas[0]) + ' ' + inicioMinusculo(textoStatusParcela(resumo.vencidas[0]))
        : resumo.vencidas.length + ' parcelas vencidas';
    } else if (resumo.proxima) {
      var p = resumo.proxima;
      classe = VISUAL_STATUS[p.status].classe; nomeIcone = VISUAL_STATUS[p.status].icone;
      texto = p.status === STATUS.A_VENCER && dataBR(p.vencimento)
        ? 'Próximo vencimento: ' + nomeParcela(p) + ' · ' + (p.vencimento === estado.dados.hoje ? 'hoje, ' : '') + dataBR(p.vencimento)
        : 'Próxima parcela: ' + nomeParcela(p) + ' · ' + inicioMinusculo(textoStatusParcela(p));
    }
    var linha = el('p', 'financeiro-contrato-situacao ' + classe);
    linha.appendChild(icone(nomeIcone));
    linha.appendChild(el('span', null, texto));
    return linha;
  }

  /* ---- Documentos: somente o proxy autenticado, montado a partir de IDs ---- */
  var TIPOS_DOCUMENTO = { nfse: 'file-invoice', boleto: 'barcode', proposta: 'file-description', 'proposta-aceita':'file-description', comprovante:'file-check' };
  function urlDocumento(doc) {
    if (!Object.prototype.hasOwnProperty.call(TIPOS_DOCUMENTO, doc.tipo)) return null;
    if (doc.tipo === 'proposta-aceita' && /^rec[A-Za-z0-9]{14}$/.test(doc.registroId || '') && doc.anexoId === 'original')
      return '/api/propostas/' + encodeURIComponent(doc.registroId) + '/proposta-aceita';
    if (doc.tipo === 'comprovante' && /^rec[A-Za-z0-9]{14}$/.test(doc.registroId || '') && doc.anexoId === 'proof')
      return '/api/propostas/' + encodeURIComponent(doc.registroId) + '/comprovante';
    if (!/^rec[A-Za-z0-9]{14}$/.test(doc.registroId || '') || !/^att[A-Za-z0-9]{14}$/.test(doc.anexoId || '')) return null;
    return '/api/financeiro/documentos/' + encodeURIComponent(doc.tipo) + '/' + encodeURIComponent(doc.registroId) + '/' + encodeURIComponent(doc.anexoId);
  }
  // opcoes: contexto (complementa o nome acessível), quitado (boleto de parcela
  // paga fica em segundo plano), vazio (texto sem documentos), semTitulo.
  function listaDocumentos(documentos, opcoes) {
    opcoes = opcoes || {};
    var bloco = el('div', 'financeiro-documentos');
    if (!opcoes.semTitulo) bloco.appendChild(el('h5', 'financeiro-documentos-titulo', 'Documentos'));
    var vistos = new Set();
    var ordem = {'proposta-aceita': 0, proposta: 0, comprovante: 1, nfse: 2, boleto: 3};
    var validos = documentos.filter(function (doc) {
      if (!doc || !urlDocumento(doc)) return false;
      var chave = urlDocumento(doc);
      if (vistos.has(chave)) return false;
      vistos.add(chave);
      return true;
    }).sort(function (a, b) { return (ordem[a.tipo] ?? 9) - (ordem[b.tipo] ?? 9); });
    if (!validos.length) {
      bloco.appendChild(el('p', 'financeiro-documentos-vazio', opcoes.vazio || TEXTO_SEM_DOCUMENTOS));
      return bloco;
    }
    var lista = el('ul', 'financeiro-documentos-lista');
    validos.forEach(function (doc) {
      var quitado = Boolean(opcoes.quitado) && doc.tipo === 'boleto';
      var item = el('li', 'financeiro-documento' + (quitado ? ' quitado' : ''));
      var marca = el('span', 'financeiro-documento-icone');
      marca.appendChild(icone(TIPOS_DOCUMENTO[doc.tipo]));
      item.appendChild(marca);
      var textos = el('span', 'financeiro-documento-textos');
      textos.appendChild(el('strong', null, (doc.rotulo || 'Documento') + (quitado ? ' · parcela paga' : '')));
      var nome = el('span', 'financeiro-documento-nome', doc.nome || '');
      nome.title = doc.nome || '';
      textos.appendChild(nome);
      var tamanho = textoTamanho(doc.tamanho);
      if (tamanho) textos.appendChild(el('span', 'financeiro-documento-tamanho', tamanho));
      item.appendChild(textos);
      var link = el('a', 'financeiro-documento-acao');
      link.href = urlDocumento(doc);
      link.rel = 'noopener noreferrer';
      var alvo = (doc.rotulo || 'documento') + (opcoes.contexto ? ' ' + opcoes.contexto : '') + ': ' + (doc.nome || '');
      if (doc.visualizavel) {
        link.target = '_blank';
        link.appendChild(icone('external-link'));
        link.appendChild(document.createTextNode('Abrir'));
        link.setAttribute('aria-label', 'Abrir ' + alvo);
      } else {
        link.setAttribute('download', '');
        link.appendChild(icone('download'));
        link.appendChild(document.createTextNode('Baixar'));
        link.setAttribute('aria-label', 'Baixar ' + alvo);
      }
      item.appendChild(link);
      lista.appendChild(item);
    });
    bloco.appendChild(lista);
    return bloco;
  }

  /* ---- Detalhes (inline, sem modal): o contrato e cada parcela em blocos separados ---- */
  function itemDetalhe(grade, rotulo, valor) {
    var item = el('div', 'financeiro-detalhe-item');
    item.appendChild(el('dt', null, rotulo));
    item.appendChild(el('dd', null, valor));
    grade.appendChild(item);
  }
  // Cada parcela com percentual, valor, status e os próprios documentos.
  function cartaoParcela(parcela, contrato) {
    var item = el('li', 'financeiro-parcela ' + VISUAL_STATUS[parcela.status].classe);
    var cabeca = el('div', 'financeiro-parcela-cabeca');
    cabeca.appendChild(el('h5', 'financeiro-parcela-nome', nomeParcela(parcela)));
    var pct = percentual(parcela.percentual);
    if (pct) cabeca.appendChild(el('span', 'financeiro-parcela-percentual', pct));
    cabeca.appendChild(el('strong', 'financeiro-parcela-valor financeiro-num', moeda(parcela.valor)));
    item.appendChild(cabeca);
    item.appendChild(seloStatus(parcela));
    var nota = notaParcela(parcela, contrato.prazoPagamentoDias);
    if (nota) item.appendChild(el('p', 'financeiro-parcela-nota', nota));
    item.appendChild(listaDocumentos(Array.isArray(parcela.documentos) ? parcela.documentos : [], {
      contexto: 'da ' + nomeParcela(parcela),
      quitado: parcela.status === STATUS.PAGO,
      vazio: parcela.status === STATUS.AGUARDANDO ? TEXTO_SEM_DOCUMENTOS_NF : TEXTO_SEM_DOCUMENTOS,
      semTitulo: true
    }));
    return item;
  }
  function detalhesContrato(contrato) {
    var caixa = el('div', 'financeiro-detalhe');
    if (contrato.revisao) {
      caixa.appendChild(el('p', 'financeiro-detalhe-alerta', 'Este contrato foi cancelado e possui cobrança em revisão pela ITR.'));
    }
    // Contrato: só o que o cartão não mostra, mais os documentos do contrato.
    var secaoContrato = el('div', 'financeiro-secao');
    secaoContrato.appendChild(el('h4', 'financeiro-secao-titulo', 'Contrato'));
    var corpo = el('div', 'financeiro-secao-contrato');
    var grade = el('dl', 'financeiro-detalhe-grade');
    itemDetalhe(grade, 'Status do contrato', contrato.status || '—');
    itemDetalhe(grade, 'Prazo para pagamento', textoPrazo(contrato.prazoPagamentoDias));
    // Mesmo nome do Comprovante de Contrato (um por cliente, vindo do cadastro); rótulo curto para caber na grade.
    itemDetalhe(grade, 'Responsável Comercial', (estado.dados && estado.dados.assinante) || 'Não informado');
    corpo.appendChild(grade);
    corpo.appendChild(listaDocumentos(contrato.documentos || [], { contexto: 'do contrato ' + nomeContrato(contrato) }));
    secaoContrato.appendChild(corpo);
    caixa.appendChild(secaoContrato);

    var secaoParcelas = el('div', 'financeiro-secao');
    secaoParcelas.appendChild(el('h4', 'financeiro-secao-titulo', 'Parcelas'));
    var parcelas = parcelasDe(contrato);
    if (parcelas.length) {
      var lista = el('ul', 'financeiro-parcelas');
      parcelas.forEach(function (parcela) { lista.appendChild(cartaoParcela(parcela, contrato)); });
      secaoParcelas.appendChild(lista);
    } else {
      secaoParcelas.appendChild(el('p', 'financeiro-detalhe-nota-bloco', 'As parcelas aparecem aqui assim que a ITR cadastrá-las.'));
    }
    caixa.appendChild(secaoParcelas);
    return caixa;
  }

  /* ---- Filtros locais sobre o conjunto já autorizado pelo servidor ---- */
  function correspondeBusca(textos) {
    var termos = normalizarBusca(estado.busca).split(/\s+/).filter(Boolean);
    if (!termos.length) return true;
    var alvo = normalizarBusca(textos.join(' '));
    return termos.every(function (t) { return alvo.indexOf(t) >= 0; });
  }
  function textosContrato(c) {
    return [c.nome, c.proposta && c.proposta.numero];
  }

  /* ---- Cartões de contrato ---- */
  function botaoDetalhes(id, rotulo) {
    var b = botao('financeiro-detalhes-btn', null, 'detalhes');
    b.setAttribute('aria-expanded', estado.abertas.has(id) ? 'true' : 'false');
    b.setAttribute('aria-controls', 'fin-det-' + id);
    b.setAttribute('aria-label', 'Detalhes de ' + rotulo);
    b.setAttribute('data-id', id);
    b.appendChild(el('span', 'financeiro-detalhes-texto', 'Detalhes'));
    b.appendChild(icone('chevron-down'));
    return b;
  }
  // Cartão geral (sem a palavra "Situação"): contrato, valor e divisão em %,
  // quanto já foi pago e o próximo passo. "Detalhes" abre contrato e parcelas.
  function cartaoContrato(contrato) {
    var id = contrato.id;
    var aberto = estado.abertas.has(id);
    var item = el('li', 'financeiro-contrato' + (aberto ? ' aberto' : ''));
    item.setAttribute('data-id', id);
    var resumo = resumoParcelas(contrato);

    var topo = el('div', 'financeiro-contrato-resumo');
    var cabeca = el('div', 'financeiro-contrato-cabeca');
    var identidade = el('div', 'financeiro-contrato-identidade');
    identidade.appendChild(el('h3', 'financeiro-contrato-nome', nomeContrato(contrato)));
    var meta = [];
    if (contrato.proposta && contrato.proposta.numero) meta.push('Proposta ' + contrato.proposta.numero);
    if (dataBR(contrato.dataAssinatura)) meta.push('Assinado em ' + dataBR(contrato.dataAssinatura));
    if (meta.length) identidade.appendChild(el('p', 'financeiro-contrato-meta', meta.join(' · ')));
    cabeca.appendChild(identidade);
    var total = el('div', 'financeiro-contrato-total');
    total.appendChild(el('strong', 'financeiro-num', moeda(contrato.valorTotal)));
    var divisao = divisaoPercentual(contrato);
    total.appendChild(el('span', null, condicaoPagamento(contrato) + (divisao ? ' · ' + divisao : '')));
    cabeca.appendChild(total);
    topo.appendChild(cabeca);

    // Progresso só com base segura (contrato ativo com parcelas conferidas).
    if (resumo.total && contrato.situacao !== SITUACAO.CANCELADO && contrato.situacao !== SITUACAO.CONFERENCIA) {
      var progresso = el('div', 'financeiro-contrato-progresso');
      var barra = el('progress', 'financeiro-progresso');
      barra.setAttribute('max', '100');
      barra.setAttribute('value', String(Math.round(100 * (resumo.fracao !== null ? resumo.fracao : resumo.pagas / resumo.total))));
      barra.setAttribute('aria-hidden', 'true');
      progresso.appendChild(barra);
      var texto = 'Nenhuma parcela paga ainda';
      if (resumo.pagas) {
        texto = resumo.pagas + ' de ' + resumo.total + (resumo.total === 1 ? ' parcela paga' : ' parcelas pagas');
        if (resumo.valorPago !== null && typeof contrato.valorTotal === 'number') {
          texto += ' · ' + moeda(resumo.valorPago) + ' de ' + moeda(contrato.valorTotal);
        }
        if (resumo.fracao !== null) texto += ' (' + percentual(resumo.fracao) + ')';
      }
      progresso.appendChild(el('p', 'financeiro-progresso-texto', texto));
      topo.appendChild(progresso);
    }

    var pe = el('div', 'financeiro-contrato-pe');
    pe.appendChild(linhaSituacao(contrato, resumo));
    pe.appendChild(botaoDetalhes(id, nomeContrato(contrato).slice(0, 120)));
    topo.appendChild(pe);
    item.appendChild(topo);

    var detalhe = detalhesContrato(contrato);
    detalhe.id = 'fin-det-' + id;
    detalhe.hidden = !aberto;
    item.appendChild(detalhe);
    return item;
  }
  function renderizarContratos() {
    var area = $('financeiroTabela');
    area.replaceChildren();
    var contratos = (estado.dados.contratos || []).filter(function (c) {
      return correspondeBusca(textosContrato(c));
    });
    if (!contratos.length) {
      area.appendChild(el('p', 'financeiro-vazio', normalizarBusca(estado.busca)
        ? 'Nenhum contrato encontrado para esta busca.' : TEXTO_SEM_CONTRATOS));
      return;
    }
    var lista = el('ul', 'financeiro-contratos');
    contratos.forEach(function (contrato) { lista.appendChild(cartaoContrato(contrato)); });
    area.appendChild(lista);
    converterIcones(area);
  }

  function alternarDetalhe(id) {
    var aberto = estado.abertas.has(id);
    if (aberto) estado.abertas.delete(id);
    else estado.abertas.add(id);
    var detalhe = $('fin-det-' + id);
    if (detalhe) detalhe.hidden = aberto;
    var area = $('financeiroTabela');
    Array.prototype.forEach.call(area.querySelectorAll('.financeiro-detalhes-btn'), function (b) {
      if (b.getAttribute('data-id') === id) b.setAttribute('aria-expanded', aberto ? 'false' : 'true');
    });
    Array.prototype.forEach.call(area.querySelectorAll('li.financeiro-contrato'), function (li) {
      if (li.getAttribute('data-id') === id) li.classList.toggle('aberto', !aberto);
    });
  }

  /* ---- Estados: carregando, processamento, erro, indisponível ---- */
  function ocultarConteudo() {
    ['financeiroBuscaCaixa', 'financeiroAvisos', 'financeiroTabela', 'financeiroAtualizado'].forEach(function (id) {
      $(id).hidden = true;
    });
    $('financeiroTabela').replaceChildren();
  }
  function mostrarEstado(conteudo, carregando) {
    var caixa = $('financeiroEstado');
    caixa.replaceChildren();
    caixa.classList.toggle('carregando', Boolean(carregando));
    caixa.appendChild(conteudo);
    caixa.hidden = false;
    converterIcones(caixa);
  }
  function mostrarCarregando() {
    ocultarConteudo();
    var bloco = el('div', 'financeiro-skeleton');
    bloco.appendChild(el('span', 'visualmente-oculto', 'Carregando informações financeiras…'));
    for (var i = 0; i < 4; i += 1) {
      var linha = el('div', 'financeiro-skeleton-linha');
      linha.setAttribute('aria-hidden', 'true');
      ['curta', 'media', 'curta', 'media', 'curta'].forEach(function (largura) {
        linha.appendChild(el('span', 'portal-skeleton-linha financeiro-skeleton-' + largura));
      });
      bloco.appendChild(linha);
    }
    mostrarEstado(bloco, true);
  }
  function mostrarMensagem(classe, nomeIcone, titulo, texto, rotuloBotao) {
    var bloco = el('div', 'financeiro-mensagem ' + classe);
    var marca = el('span', 'financeiro-mensagem-icone');
    marca.appendChild(icone(nomeIcone));
    bloco.appendChild(marca);
    var corpo = el('div', 'financeiro-mensagem-corpo');
    if (titulo) corpo.appendChild(el('h3', null, titulo));
    corpo.appendChild(el('p', null, texto));
    if (rotuloBotao) {
      var b = botao('btn-sec financeiro-recarregar', null, 'recarregar');
      b.appendChild(icone('refresh'));
      b.appendChild(document.createTextNode(rotuloBotao));
      corpo.appendChild(b);
    }
    bloco.appendChild(corpo);
    mostrarEstado(bloco, false);
  }
  function mostrarErro() {
    ocultarConteudo();
    mostrarMensagem('erro', 'wifi-off', null, TEXTO_ERRO, 'Tentar novamente');
  }
  function mostrarIndisponivel() {
    ocultarConteudo();
    mostrarMensagem('indisponivel', 'circle-x', null, TEXTO_INDISPONIVEL, null);
    if (typeof NAVEGACAO_ATUAL === 'object' && NAVEGACAO_ATUAL) NAVEGACAO_ATUAL.financeiro = false;
    nav.hidden = true;
  }
  function mostrarProcessamento() {
    ocultarConteudo();
    mostrarMensagem('processamento', 'clock', 'Preparando informações financeiras', TEXTO_PROCESSAMENTO, 'Verificar novamente');
  }
  // Registros existem, mas estão inconsistentes: não é "processamento".
  function mostrarConferencia() {
    ocultarConteudo();
    mostrarMensagem('conferencia', 'clipboard-text', 'Informações em conferência', TEXTO_CONFERENCIA, 'Verificar novamente');
    renderizarAvisos(false);
  }
  function mostrarSemContratos() {
    ocultarConteudo();
    mostrarMensagem('vazio', 'folder-open', null, TEXTO_SEM_CONTRATOS, 'Verificar novamente');
  }

  function textoAtualizado(iso) {
    var data = iso ? new Date(iso) : null;
    if (!data || isNaN(data.getTime())) return '';
    var hora = data.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    var hoje = new Date();
    var mesmoDia = data.toDateString() === hoje.toDateString();
    return mesmoDia ? 'Atualizado às ' + hora : 'Atualizado em ' + data.toLocaleDateString('pt-BR') + ' às ' + hora;
  }
  // Na tela de conferência, a mensagem principal já cobre a contagem. Proposta
  // aceita ainda sem contrato não gera aviso na lista (a tabela só lista contratos).
  function renderizarAvisos(incluirConferencia) {
    var avisos = $('financeiroAvisos');
    var p = estado.dados.pendencias || {};
    var itens = [];
    if (incluirConferencia !== false && p.itensEmConferencia > 0) {
      itens.push(p.itensEmConferencia === 1
        ? '1 item está em conferência pela ITR e ainda não aparece na lista.'
        : p.itensEmConferencia + ' itens estão em conferência pela ITR e ainda não aparecem na lista.');
    }
    avisos.replaceChildren();
    if (!itens.length) { avisos.hidden = true; return; }
    var lista = el('ul');
    itens.forEach(function (texto) {
      var li = el('li');
      li.appendChild(icone('clock'));
      li.appendChild(el('span', null, texto));
      lista.appendChild(li);
    });
    avisos.appendChild(lista);
    avisos.hidden = false;
    converterIcones(avisos);
  }

  function renderizar() {
    var dados = estado.dados;
    if (!dados) return;
    if (dados.estado === 'processamento') { mostrarProcessamento(); return; }
    if (dados.estado === 'conferencia') { mostrarConferencia(); return; }
    if (dados.estado === 'vazio') { mostrarSemContratos(); return; }

    var caixaEstado = $('financeiroEstado');
    caixaEstado.hidden = true;
    caixaEstado.replaceChildren();
    var atualizado = $('financeiroAtualizado');
    atualizado.textContent = textoAtualizado(dados.atualizadoEm);
    atualizado.hidden = !atualizado.textContent;
    $('financeiroBuscaCaixa').hidden = false;
    renderizarAvisos();
    // Contratos começam recolhidos; "Detalhes" expande cada um.
    estado.abertas = new Set();
    $('financeiroTabela').hidden = false;
    renderizarContratos();
  }

  /* ---- Carregamento (sem polling e sem cache; nova consulta a cada abertura ou ação) ---- */
  function carregar() {
    if (estado.emVoo) return estado.emVoo;
    // Dados anteriores saem da tela: nunca exibir números antigos como atuais.
    estado.dados = null;
    mostrarCarregando();
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, TIMEOUT_MS) : null;
    estado.emVoo = fetch('/api/financeiro', { credentials: 'same-origin', cache: 'no-store', signal: controller ? controller.signal : undefined })
      .then(function (resp) {
        if (resp.status === 401) {
          window.location.replace('/login.html');
          return null;
        }
        if (resp.status === 403 || resp.status === 404) {
          mostrarIndisponivel();
          return null;
        }
        return ITR.jsonSeguro(resp).then(function (dados) {
          var valido = resp.ok && dados && dados.sucesso === true && ESTADOS.indexOf(dados.estado) >= 0
            && Array.isArray(dados.contratos);
          if (!valido) throw new Error('Resposta financeira inválida');
          estado.dados = dados;
          renderizar();
        });
      })
      .catch(function () {
        estado.dados = null;
        mostrarErro();
      })
      .finally(function () {
        if (timer) clearTimeout(timer);
        estado.emVoo = null;
      });
    return estado.emVoo;
  }

  function ativarViewFinanceiro() {
    if (typeof NAVEGACAO_ATUAL !== 'object' || !NAVEGACAO_ATUAL || NAVEGACAO_ATUAL.financeiro !== true) {
      if (typeof ativarViewInicial === 'function') ativarViewInicial();
      return;
    }
    ocultarViewsPortal();
    painel.hidden = false;
    limparNavAtiva();
    nav.classList.add('ativo');
    document.body.classList.remove('conta-ativa');
    carregar();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ---- Eventos ---- */
  nav.addEventListener('click', ativarViewFinanceiro);

  // Clique no resumo do cartão também expande; links e botões mantêm o próprio comportamento.
  $('financeiroTabela').addEventListener('click', function (e) {
    var b = e.target.closest('.financeiro-detalhes-btn');
    if (b) { alternarDetalhe(b.getAttribute('data-id')); return; }
    if (e.target.closest('a, button, input, select, textarea')) return;
    var resumo = e.target.closest('.financeiro-contrato-resumo');
    var cartao = resumo && resumo.closest('li.financeiro-contrato');
    if (cartao) alternarDetalhe(cartao.getAttribute('data-id'));
  });

  $('financeiroBusca').addEventListener('input', function () {
    estado.busca = this.value.slice(0, 60);
    if (!estado.dados) return;
    renderizarContratos();
  });

  $('financeiroEstado').addEventListener('click', function (e) {
    if (e.target.closest('[data-acao="recarregar"]')) carregar();
  });

  // Proposta aceita durante a sessão (a confirmação acontece em outra guia):
  // ao voltar para o Portal, a navegação é reconsultada no máximo a cada 30 s
  // para exibir o Financeiro. Não há polling; o servidor continua decidindo.
  var ultimaRevisaoNavegacao = Date.now();
  window.addEventListener('focus', function () {
    if (!nav.hidden || document.body.classList.contains('portal-carregando')) return;
    if (typeof NAVEGACAO_ATUAL !== 'object' || !NAVEGACAO_ATUAL || NAVEGACAO_ATUAL.propostas !== true) return;
    if (Date.now() - ultimaRevisaoNavegacao < 30000) return;
    ultimaRevisaoNavegacao = Date.now();
    fetch('/api/navegacao', { credentials: 'same-origin', cache: 'no-store' })
      .then(function (resp) { return resp.ok ? ITR.jsonSeguro(resp) : null; })
      .then(function (dados) {
        if (dados && dados.sucesso === true && dados.financeiro === true && NAVEGACAO_ATUAL) {
          NAVEGACAO_ATUAL.financeiro = true;
          nav.hidden = false;
        }
      })
      .catch(function () {});
  });
})();
