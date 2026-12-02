'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

const originalModuleLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'dotenv') return { config() { return {}; } };
  return originalModuleLoad.call(this, request, parent, isMain);
};
process.env.PORTAL_NOTIFICATIONS_URL = 'http://localhost:3001';
process.env.PORTAL_NOTIFICATIONS_HMAC_SECRET = Buffer.alloc(32, 1).toString('base64');
process.on('exit', () => { Module._load = originalModuleLoad; });

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async text() { return JSON.stringify(body); } };
}
function env() {
  process.env.AIRTABLE_TOKEN = 'test-token';
  process.env.AIRTABLE_BASE_ID = 'appTESTBASE12345';
  process.env.DB_HOST = 'localhost'; process.env.DB_USER = 'test'; process.env.DB_PASS = 'test'; process.env.DB_NAME = 'test';
  process.env.PORTAL_SECURITY_PEPPER = Buffer.alloc(32, 7).toString('base64');
  process.env.CLIENT_PASSWORDS_ENABLED = 'false';
  process.env.PORTAL_SCOPE_PAGE_PACE_MS = '120';
}

async function runScenario({ clients, works, seedId, modo = 'todos', presence = false, amostras = [] }) {
  env();
  const originalFetch = global.fetch;
  global.fetch = async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname.endsWith('/tblkQxQ6q7cBKXZ3C')) return jsonResponse({ records: clients });
    if (parsed.pathname.endsWith('/tblJAP4Av9sWm8SmL')) return jsonResponse({ records: works });
    if (parsed.pathname.endsWith('/tblYtVM2crMxpxHgG')) return jsonResponse({ records: [] });
    if (decodeURIComponent(parsed.pathname).endsWith('/Ordem de Serviço')) return jsonResponse({ records: [] });
    if (parsed.pathname.endsWith('/Amostras')) {
      assert.equal(parsed.searchParams.get('filterByFormula'), "{Nome Amostra}!=''", 'só amostras com nome');
      assert.deepEqual(parsed.searchParams.getAll('fields[]'), ['ID Amostra', 'Nome Amostra', 'Last Modified Time']);
      return jsonResponse({ records: amostras });
    }
    throw new Error(`URL nao prevista: ${url}`);
  };
  try {
    for (const rel of ['../config', '../lib/client-scope', '../airtable']) delete require.cache[require.resolve(rel)];
    const { buscarTrabalhosDoCliente, temTrabalhosAutorizados } = require('../airtable');
    if (presence) return await temTrabalhosAutorizados(seedId);
    return await buscarTrabalhosDoCliente(seedId, null, modo, 3);
  } finally { global.fetch = originalFetch; }
}

test('escopo empresarial mantém filiais distintas isoladas sem vínculo autorizado', async () => {
  const A=`rec${'A'.repeat(14)}`, B=`rec${'B'.repeat(14)}`, C=`rec${'C'.repeat(14)}`;
  const clients=[
    {id:A,fields:{'ID Cliente':'Grupo Aterpa','Nome Cliente':'Grupo Aterpa',CNPJ:'17162983000165','Email Cliente':'a@aterpa.com.br'}},
    {id:B,fields:{'ID Cliente':'Aterpa - Macae','Nome Cliente':'Grupo Aterpa',CNPJ:'17162983005124','Email Cliente':'b@aterpa.com.br'}},
    {id:C,fields:{'ID Cliente':'Outro Cliente','Nome Cliente':'Outro Cliente',CNPJ:'99999999999999','Email Cliente':'outro@example.com'}}
  ];
  const works=[];
  for(let i=0;i<4;i++) works.push({id:`rec${('D'+String(i)).padEnd(14,'D')}`,createdTime:'2026-09-01T12:00:00.000Z',fields:{Cliente:[A],'ID Trabalho':`Grupo Aterpa_A-${i}`,'Link Amostras':`Amostra A ${i}`,'Status Cliente':'Amostra Recebida'}});
  for(let i=0;i<4;i++) works.push({id:`rec${('E'+String(i)).padEnd(14,'E')}`,createdTime:'2026-09-01T12:00:00.000Z',fields:{Cliente:[B],'ID Trabalho':`Grupo Aterpa_B-${i}`,'Link Amostras':`Amostra B ${i}`,'Status Cliente':'Amostra Recebida'}});
  works.push({id:`rec${'F'.repeat(14)}`,createdTime:'2026-09-01T12:00:00.000Z',fields:{Cliente:[C],'ID Trabalho':'Outro_X','Link Amostras':'Segredo outro tenant','Status Cliente':'Amostra Recebida'}});
  const result=await runScenario({clients,works,seedId:A});
  assert.equal(result.trabalhos.length,4);
  assert.ok(result.trabalhos.every(t=>t.id!==`rec${'F'.repeat(14)}`));
});

test('card traz o Nome Amostra do cliente com o ID; sem nome, só o ID; nome só da amostra ligada ao trabalho', async () => {
  const A=`rec${'K'.repeat(14)}`;
  const S1=`rec${'L'.repeat(14)}`, S2=`rec${'M'.repeat(14)}`, S3=`rec${'N'.repeat(14)}`, S4=`rec${'O'.repeat(14)}`;
  const clients=[{id:A,fields:{'ID Cliente':'Empresa K','Nome Cliente':'Empresa K',CNPJ:'33333333000133','Email Cliente':'k@k.com'}}];
  const work=(n,link,amostra)=>({id:`rec${n.repeat(14)}`,createdTime:'2026-09-01T12:00:00.000Z',
    fields:{Cliente:[A],'ID Trabalho':`Empresa K_${n}`,'Link Amostras':link,Amostra:amostra,'Status Cliente':'Amostra Recebida'}});
  const works=[work('P','26-0504',[S1]),work('Q','Amostra 02',[S2]),work('R','AMOSTRA 06',[S3]),work('S','X-1',[])];
  // Só as amostras com nome voltam do Airtable; S4 é de outro trabalho e tem o mesmo texto "X-1".
  const amostras=[
    {id:S1,fields:{'ID Amostra':'26-0504','Nome Amostra':'Jazida 1 Furo 127'}},
    {id:S3,fields:{'ID Amostra':'AMOSTRA 06','Nome Amostra':'Amostra 06'}},
    {id:S4,fields:{'ID Amostra':'X-1','Nome Amostra':'Nome de outro cliente'}}
  ];
  const result=await runScenario({clients,works,seedId:A,amostras});
  const porLink=Object.fromEntries(result.trabalhos.map(t=>[t.amostra,t.amostra_nome]));
  assert.deepEqual(porLink,{'26-0504':'Jazida 1 Furo 127','Amostra 02':null,'AMOSTRA 06':null,'X-1':null});
});

test('última alteração do cliente: status e amostra com hora do Airtable, sobre todos os trabalhos do escopo', async () => {
  const A=`rec${'T'.repeat(14)}`, X=`rec${'U'.repeat(14)}`, S1=`rec${'V'.repeat(14)}`;
  const W1=`rec${'W'.repeat(14)}`, W2=`rec${'Y'.repeat(14)}`, W3=`rec${'Z'.repeat(14)}`;
  const clients=[
    {id:A,fields:{'ID Cliente':'Empresa T','Nome Cliente':'Empresa T',CNPJ:'44444444000144','Email Cliente':'t@t.com'}},
    {id:X,fields:{'ID Cliente':'Empresa U','Nome Cliente':'Empresa U',CNPJ:'55555555000155','Email Cliente':'u@u.com'}}
  ];
  const works=[
    // Antigo (fora do modo "recente"), com status trocado em 30/11 e amostra editada em 01/12.
    {id:W1,createdTime:'2025-01-10T12:00:00.000Z',fields:{Cliente:[A],'ID Trabalho':'Empresa T_1','Link Amostras':'26-0001',Amostra:[S1],
      'Status Cliente':'Relatório Disponível','Data da Última Mudança de Status':'2026-11-30T15:20:00.000Z'}},
    {id:W2,createdTime:'2026-11-25T07:59:00.000Z',fields:{Cliente:[A],'ID Trabalho':'Empresa T_2','Link Amostras':'26-0002',
      'Status Cliente':'Amostra Recebida','Data da Última Mudança de Status':'2026-11-25T08:00:00.000Z'}},
    // Outro cliente, mais recente: não pode contar.
    {id:W3,createdTime:'2026-12-01T11:00:00.000Z',fields:{Cliente:[X],'ID Trabalho':'Empresa U_1','Link Amostras':'26-0003',
      'Status Cliente':'Amostra Recebida','Data da Última Mudança de Status':'2026-12-01T11:00:00.000Z'}}
  ];
  const amostra={id:S1,fields:{'ID Amostra':'26-0001','Nome Amostra':'Furo 1','Last Modified Time':'2026-12-01T09:30:00.000Z'}};
  const comAmostra=await runScenario({clients,works,seedId:A,modo:'recente',amostras:[amostra]});
  assert.ok(!comAmostra.trabalhos.some(t=>t.id===W1),'W1 fica fora da lista recente');
  assert.equal(comAmostra.ultima_alteracao,'2026-12-01T09:30:00.000Z','edição da amostra é a mais recente');
  const semAmostra=await runScenario({clients,works,seedId:A,modo:'recente',amostras:[]});
  assert.equal(semAmostra.ultima_alteracao,'2026-11-30T15:20:00.000Z','troca de status de trabalho antigo conta');
});

test('uma amostra igual isolada nao rompe tenant isolation', async () => {
  const A=`rec${'G'.repeat(14)}`, B=`rec${'H'.repeat(14)}`;
  const clients=[
    {id:A,fields:{'ID Cliente':'Empresa A','Nome Cliente':'Empresa A',CNPJ:'11111111111111','Email Cliente':'a@a.com'}},
    {id:B,fields:{'ID Cliente':'Empresa B','Nome Cliente':'Empresa B',CNPJ:'22222222222222','Email Cliente':'b@b.com'}}
  ];
  const works=[
    {id:`rec${'I'.repeat(14)}`,createdTime:'2026-09-01T12:00:00.000Z',fields:{Cliente:[A],'ID Trabalho':'Empresa A_X','Link Amostras':'Brita 0 Pedreira Comum','Status Cliente':'Amostra Recebida'}},
    {id:`rec${'J'.repeat(14)}`,createdTime:'2026-09-01T12:00:00.000Z',fields:{Cliente:[B],'ID Trabalho':'Empresa B_X','Link Amostras':'Brita 0 Pedreira Comum','Status Cliente':'Amostra Recebida'}}
  ];
  const result=await runScenario({clients,works,seedId:A});
  assert.equal(result.trabalhos.length,1);
  assert.equal(result.trabalhos[0].id,`rec${'I'.repeat(14)}`);
});

test('identidade por CNPJ não consulta trabalhos e reúne só seus contatos', async () => {
  env(); const previous=global.fetch;let requests=0;
  const records=[
    {id:'recAAAAAAAAAAAAAA',fields:{CNPJ:'12345678000190','Sigla Cliente':'EX','Email Cliente':'a@example.test;b@example.test'}},
    {id:'recBBBBBBBBBBBBBB',fields:{CNPJ:'12345678000190','Sigla Cliente':'EX','Email Cliente':'c@example.test'}},
    {id:'recCCCCCCCCCCCCCC',fields:{CNPJ:'99999999000190','Sigla Cliente':'OUT','Email Cliente':'outsider@example.test'}}
  ];
  global.fetch=async url=>{assert.match(String(url),/tblkQxQ6q7cBKXZ3C/);requests++;return jsonResponse({records});};
  try{
    delete require.cache[require.resolve('../airtable')];const api=require('../airtable');
    const [a,b]=await Promise.all([api.buscarIdentidadeAcesso('12345678000190'),api.buscarIdentidadeAcesso('12345678000190')]);
    assert.equal(requests,1);assert.equal(a.accessPassword,'EX123456');assert.equal(a.id,b.id);assert.deepEqual(a.emails,['a@example.test','b@example.test','c@example.test']);
    assert.equal(await api.buscarIdentidadeAcesso('00000000000000'),null);
    records[1].fields['Sigla Cliente']='BAD';delete require.cache[require.resolve('../airtable')];await assert.rejects(require('../airtable').buscarIdentidadeAcesso('12345678000190'),{code:'ACCESS_DATA_INVALID'});
  }finally{global.fetch=previous;}
});


test('listagem restaura PDF publicado sem exigir novamente aprovacao ou nome do rascunho', async () => {
 const A='recAAAAAAAAAAAAAA';
 const clients=[{id:A,fields:{CNPJ:'12345678000190','ID Cliente':'Teste'}}];
 const pdf={url:'https://dl.airtable.com/publicado.pdf',filename:'publicado.pdf',type:'application/pdf'};
 const works=[{id:'recBBBBBBBBBBBBBB',createdTime:'2026-09-01T12:00:00Z',fields:{Cliente:[A],'Relatórios_Aprovados':[pdf],'Relatórios':[{...pdf,filename:'rascunho.pdf'}],'Aprovação':'Em Andamento'}}];
 const result=await runScenario({clients,works,seedId:A});
 assert.equal(result.trabalhos.length,1);
 assert.equal(result.trabalhos[0].pdf,true);
});

test('download preserva aprovacao e nome do publicado conforme baseline', async () => {
 env(); const previous=global.fetch;
 const pdf={url:'https://dl.airtable.com/publicado.pdf',filename:'publicado.pdf',type:'application/pdf'};
 let fields={'Aprovação':'Aprovado','Relatórios_Aprovados':[pdf],'Relatórios':[pdf]};
 global.fetch=async url=>{assert.match(String(url),/tblJAP4Av9sWm8SmL\/recBBBBBBBBBBBBBB$/);return jsonResponse({id:'recBBBBBBBBBBBBBB',fields});};
 try {
  delete require.cache[require.resolve('../airtable')];const api=require('../airtable');
  assert.equal((await api.urlRelatorioAprovado('recBBBBBBBBBBBBBB')).url,pdf.url);
  fields={...fields,'Aprovação':'Em Andamento'};assert.equal(await api.urlRelatorioAprovado('recBBBBBBBBBBBBBB'),null);
  fields={...fields,'Aprovação':'Aprovado','Relatórios':[{...pdf,filename:'novo.pdf'}]};assert.equal(await api.urlRelatorioAprovado('recBBBBBBBBBBBBBB'),null);
 } finally {global.fetch=previous;}
});

test('historico consulta IDs em lote sem carregar snapshot de todos os clientes', async () => {
 env();const previous=global.fetch;let detailCalls=0;
 global.fetch=async url=>{
  const parsed=new URL(String(url));
  if(parsed.pathname.endsWith('/tblJAP4Av9sWm8SmL')){assert.match(parsed.searchParams.get('filterByFormula'), /RECORD_ID\(\)='recBBBBBBBBBBBBBB'/);detailCalls++;return jsonResponse({records:[{id:'recBBBBBBBBBBBBBB',fields:{'ID Trabalho':'TRABALHO HISTORICO'}}]});}
  if(decodeURIComponent(parsed.pathname).endsWith('/Ordem de Serviço')) return jsonResponse({records:[]});
  throw new Error('Consulta fora do contrato do historico');
 };
 try{
  delete require.cache[require.resolve('../airtable')];const api=require('../airtable');
  const result=await api.detalhesTrabalhosPorIds(['recBBBBBBBBBBBBBB','recBBBBBBBBBBBBBB']);
  assert.equal(detailCalls,1);assert.equal(result.get('recBBBBBBBBBBBBBB').id_trabalho,'TRABALHO HISTORICO');
 }finally{global.fetch=previous;}
});

test('PDF por ID continua correto apos reordenacao e nao substitui arquivo removido', async()=>{
 env();const previous=global.fetch;
 const a={id:'attA',filename:'a.pdf',url:'https://dl.airtable.com/a.pdf',type:'application/pdf'};
 const b={id:'attB',filename:'b.pdf',url:'https://dl.airtable.com/b.pdf',type:'application/pdf'};
 let fields={'Aprovação':'Aprovado','Relatórios_Aprovados':[a,b]};
 global.fetch=async()=>jsonResponse({id:'recBBBBBBBBBBBBBB',fields});
 try{
  delete require.cache[require.resolve('../airtable')];const api=require('../airtable');
  assert.equal((await api.relatoriosAprovados('recBBBBBBBBBBBBBB')).length,2);
  assert.equal((await api.urlRelatorioAprovado('recBBBBBBBBBBBBBB',null,'attB')).url,b.url);
  fields['Relatórios_Aprovados']=[b,a];assert.equal((await api.urlRelatorioAprovado('recBBBBBBBBBBBBBB',null,'attB')).url,b.url);
  fields['Relatórios_Aprovados']=[a];assert.equal(await api.urlRelatorioAprovado('recBBBBBBBBBBBBBB',null,'attB'),null);
 }finally{global.fetch=previous;}
});


test('Conta reúne todos os contatos do CNPJ sem senha nem contatos de outros CNPJs', async () => {
 env(); const previous=global.fetch;
 const records=[
  {id:'recAAAAAAAAAAAAAA',fields:{CNPJ:'12345678000190','Sigla Cliente':'EX','Email Cliente':'a@example.test;B@example.test\na@example.test','WhatsApp do Cliente':'(61) 99999-1111; (61) 99999-2222'}},
  {id:'recBBBBBBBBBBBBBB',fields:{CNPJ:'12345678000190','Email Cliente':'c@example.test','WhatsApp do Cliente':['61999991111','61999993333']}},
  {id:'recCCCCCCCCCCCCCC',fields:{CNPJ:'99999999000190','Email Cliente':'a@example.test;outro@example.test','WhatsApp do Cliente':'11999999999'}}
 ];
 global.fetch=async()=>jsonResponse({records});
 try {
  delete require.cache[require.resolve('../airtable')]; const api=require('../airtable');
  const conta=await api.buscarContatosConta('12345678000190','recAAAAAAAAAAAAAA');
  assert.deepEqual(conta.emails,['a@example.test','b@example.test','c@example.test']);
  assert.deepEqual(conta.whatsapps,['(61) 99999-1111','(61) 99999-2222','61999993333']);
  assert.deepEqual(Object.keys(conta).sort(),['documento','emails','whatsapps']);
  assert.equal(await api.buscarContatosConta('12345678000190','recCCCCCCCCCCCCCC'),null);
 } finally {global.fetch=previous;}
});

test('login seguido de listagens concorrentes compartilha clientes e dicionários', async()=>{
 env(); const previous=global.fetch; const counts={};
 global.fetch=async url=>{
  const table=decodeURIComponent(new URL(url).pathname).split('/').pop();
  counts[table]=(counts[table]||0)+1;
  await new Promise(resolve=>setTimeout(resolve,10));
  if(table==='tblkQxQ6q7cBKXZ3C') return jsonResponse({records:[{id:'recAAAAAAAAAAAAAA',fields:{CNPJ:'12345678000190','Sigla Cliente':'EX'}}]});
  return jsonResponse({records:[]});
 };
 try {
  delete require.cache[require.resolve('../airtable')]; const api=require('../airtable');
  await api.buscarIdentidadeAcesso('12345678000190');
  await Promise.all(Array.from({length:8},()=>api.buscarTrabalhosDoCliente('recAAAAAAAAAAAAAA')));
  // Ensaios: uma única carga, lida em 4 faixas paralelas de Record ID.
  assert.deepEqual(counts,{tblkQxQ6q7cBKXZ3C:1,tblJAP4Av9sWm8SmL:4,tblYtVM2crMxpxHgG:1,'Ordem de Serviço':1,Amostras:1});
 } finally {global.fetch=previous;}
});

test('histórico de 120 trabalhos faz três consultas em lote e ignora IDs inválidos', async()=>{
 env(); const previous=global.fetch;let batches=0;
 const ids=Array.from({length:120},(_,i)=>'rec'+String(i).padStart(14,'0'));
 global.fetch=async url=>{
  const parsed=new URL(url);
  if(decodeURIComponent(parsed.pathname).endsWith('/Ordem de Serviço')) return jsonResponse({records:[]});
  const formula=parsed.searchParams.get('filterByFormula');
  assert.ok(formula);batches++;
  const wanted=[...formula.matchAll(/rec[0-9]{14}/g)].map(m=>m[0]);
  assert.ok(wanted.length<=50);
  return jsonResponse({records:wanted.map(id=>({id,fields:{'ID Trabalho':id}}))});
 };
 try {
  delete require.cache[require.resolve('../airtable')];const api=require('../airtable');
  const result=await api.detalhesTrabalhosPorIds([...ids,...ids,'invalid']);
  assert.equal(batches,3);assert.equal(result.size,120);
  for(const id of ids) assert.equal(result.get(id).id_trabalho,id);
 }finally{global.fetch=previous;}
});


test('menu exige trabalho efetivo: cadastro, outro CNPJ e co-vínculo ambíguo não bastam', async () => {
  const A = 'recAAAAAAAAAAAAAA', B = 'recBBBBBBBBBBBBBB';
  const clients = [{id:A,fields:{CNPJ:'11111111111111','Email Cliente':'igual@example.test'}}, {id:B,fields:{CNPJ:'22222222222222','Email Cliente':'igual@example.test'}}];
  for (const links of [null, [B], [A,B], [A]]) {
    const works = links ? [{id:'recCCCCCCCCCCCCCC', fields:{Cliente:links}}] : [];
    assert.equal(await runScenario({clients,works,seedId:A,presence:true}), links?.length === 1 && links[0] === A);
  }
});
