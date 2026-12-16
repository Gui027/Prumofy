// O simulador da landing precisa dar o mesmo resultado do painel: compara com o report() real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const k of ['LOCAL', 'DEMO']) delete process.env[k];
Object.assign(process.env, { DEFAULT_TENANT: '1', DATA_DIR: mkdtempSync(join(tmpdir(), 'prumo-sim')) });
const { db, get, set } = await import('../lib/db.js');
const { report, DEFAULT_META_AD_TAX_PCT } = await import('../lib/metrics.js');
const { cents } = await import('../lib/util.js');
await import('../public/simulador.js');
db.exec('PRAGMA synchronous=OFF'); // banco descartável: só acelera
const S = globalThis.PrumoSimulador, DIA = '2026-01-15';

// Grava o cenário no banco e devolve a linha da campanha (ou o total, se não houver linha).
function painel({ vendido, anuncios, taxas, imposto }, vendas = 1) {
  db.exec('DELETE FROM orders; DELETE FROM spend; DELETE FROM objects');
  set('revenue_tax_pct', String(imposto));
  db.prepare("INSERT INTO objects(id,level,name) VALUES('123456','campaign','C')").run();
  const net = vendido - Math.round(vendido * (taxas / 100)), parte = (v, i) => Math.floor(v * (i + 1) / vendas) - Math.floor(v * i / vendas);
  const ins = db.prepare("INSERT INTO orders(id,status,offer_type,product_name,currency,method,amount,net,net_exact,paid_day,utm_campaign) VALUES(?,'paid','main','P','BRL','pix',?,?,1,?,'123456')");
  if (vendido) for (let i = 0; i < vendas; i++) ins.run('o' + i, parte(vendido, i), parte(net, i), DIA);
  if (anuncios) db.prepare("INSERT INTO spend VALUES(?,'campaign','123456','a',?,0,0)").run(DIA, anuncios);
  const r = report(DIA, DIA);
  return { linha: r.rows[0] || r.total, total: r.total };
}
function igual(c, vendas) {
  const meu = S.calcular(c), p = painel(c, vendas);
  for (const r of [p.linha, p.total]) for (const k of Object.keys(meu)) assert.equal(meu[k], r[k], k + ' em ' + JSON.stringify(c));
  for (const [k, v] of Object.entries(meu)) assert.ok(v === null || Number.isFinite(v), k + ' não é finito em ' + JSON.stringify(c));
  for (const t of [S.leitura(meu), S.resumo(meu), S.indice(meu.roas), S.indice(meu.breakeven), S.porcento(meu.roi)]) assert.doesNotMatch(t, /NaN|Infinity|∞|null|undefined/);
  return meu;
}

test('padrões iguais aos do painel', () => {
  assert.equal(get('ad_tax_pct'), '');
  assert.equal(S.META, DEFAULT_META_AD_TAX_PCT);
  assert.equal(get('revenue_tax_base'), 'gross');
});

test('estado inicial é o exemplo da página', () => {
  const r = igual(S.INICIO, 100);
  assert.deepEqual([r.platform, r.revTax, r.adTax, r.profit], [410000, 60000, 69150, -39150]);
  assert.deepEqual([S.brl(r.profit), S.indice(r.roas), S.indice(r.breakeven), S.porcento(r.roi)], ['-R$\u00a0391,50', '2,00', '2,15', '-6,9%']);
  assert.equal(S.leitura(r), 'Com esses custos, a campanha só empata com ROAS de 2,15.');
});

test('zeros e extremos batem com o painel, sem NaN nem Infinity', () => {
  const v = [0, 1, 50, 12345, S.MAX], p = [0, 0.01, 33.33, 99.99, 100];
  for (const vendido of v) for (const anuncios of v) for (const taxas of p) for (const imposto of p) igual({ vendido, anuncios, taxas, imposto });
});

test('valores quebrados batem com o painel', () => {
  let x = 20260115; // sequência fixa: falha reproduzível
  const n = m => { x = (x * 1103515245 + 12345) % 2147483648; return x % m; };
  for (let i = 0; i < 400; i++) igual({ vendido: n(90000000), anuncios: n(50000000), taxas: n(10001) / 100, imposto: n(3001) / 100 }, 1 + n(4));
});

test('lê dinheiro no formato brasileiro, com tolerância', () => {
  for (const [t, c] of [['10.000,00', 1000000], ['R$ 10.000,00', 1000000], ['r$\u00a010.000', 1000000], ['10000', 1000000], ['10.000', 1000000], ['1.234.567,8', 123456780],
    ['10,5', 1050], ['10.5', 1050], ['10.50', 1050], ['1,234.56', 123456], ['1,000,000', 100000000], ['10.0000', 10000000], ['10.00,00', 100000], ['10,', 1000], ['10.', 1000], [',5', 50],
    ['', 0], ['  ', 0], ['R$', 0], [',', 0], ['0', 0], ['007', 700], ['0,005', 1], ['99.999.999,99', S.MAX]]) assert.equal(S.lerDinheiro(t), c, JSON.stringify(t));
  for (const t of ['abc', '-5', '1e9', '10 mil', '∞', 'NaN', '100.000.000', '9'.repeat(400)]) assert.equal(S.lerDinheiro(t), null, t);
  for (const t of ['1.005', '8.35', '0.29', '1234567.89']) if (!/\.\d{3}$/.test(t)) assert.equal(S.lerDinheiro(t.replace('.', ',')), cents(t));
});

test('lê porcentagem de 0 a 100', () => {
  for (const [t, n] of [['6', 6], ['6%', 6], [' 6,5 % ', 6.5], ['6.5', 6.5], ['6,125', 6.13], ['13,83', 13.83], ['', 0], ['100', 100], ['0,', 0]]) assert.equal(S.lerPercentual(t), n, JSON.stringify(t));
  for (const t of ['100,01', '101', '-1', 'x', '1.000,5']) assert.equal(S.lerPercentual(t), null, t);
});

test('formata sem zero negativo', () => {
  assert.equal(S.brl(0), 'R$\u00a00,00');
  assert.equal(S.porcento(-0.0000001), '0,0%');
  assert.equal(S.indice(null), '–');
});

test('não envia nem guarda nada', () => {
  const js = readFileSync(new URL('../public/simulador.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /fetch|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|cookie|https?:/);
});
