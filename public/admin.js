// Painel de administração: somente leitura. Só faz GET em /api/admin/*; o único POST é sair da própria sessão.
// Nome de cliente, oferta e campanha é texto de terceiros: só entra no HTML por txt() ou esc().
(() => {
const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
document.documentElement.dataset.theme = store('prumo_tema') === 'light' ? 'light' : 'dark';

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Além de escapar, tira controles invisíveis e de direção, que poderiam embaralhar a linha vizinha.
const limpo = s => String(s ?? '').replace(/(?!\p{Join_Control})[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim();
const txt = (s, vazio = 'Sem nome') => `<bdi>${esc(limpo(s) || vazio)}</bdi>`;
const ok = v => typeof v === 'number' && Number.isFinite(v);
const num = (v, d = 2) => ok(v) ? v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const int = v => num(v, 0);
const pct = v => ok(v) ? num(v * 100, 1) + '%' : '–';
const brl = v => ok(v) ? (v / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '–';
const brlc = v => brl(v).replace(/(,\d\d)$/, '<span class="ct">$1</span>'); // centavos somem só na lista do celular
const cls = v => !ok(v) || !v ? '' : v < 0 ? 'loss' : 'gain';
const plural = (n, um, mais) => `${int(n)} ${n === 1 ? um : mais}`;
const TZ = { timeZone: 'America/Sao_Paulo' };
const iso = d => new Intl.DateTimeFormat('en-CA', TZ).format(d);
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const br = d => d.slice(8, 10) + '/' + d.slice(5, 7);
const data = t => !t ? '–' : new Date(/^\d{4}-\d\d-\d\d$/.test(t) ? t + 'T12:00:00Z' : t).toLocaleDateString('pt-BR', TZ);
const when = t => new Date(t).toLocaleString('pt-BR', { ...TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const semAcento = s => limpo(s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const PER = { 0: 'Hoje', '-1': 'Ontem', 7: '7 dias', 30: '30 dias', m: 'Este mês', custom: 'Datas' };
const ORDEM = ['0', '-1', '7', '30', 'm', 'custom'];
const COL = [['roi', 'ROI'], ['profit', 'Lucro'], ['gross', 'Faturamento'], ['adCost', 'Investimento'], ['roas', 'ROAS'], ['sales', 'Vendas'], ['offers', 'Ofertas'], ['new_offers', 'Ofertas novas']];
// new_offers pode faltar em uma resposta antiga: aí a coluna, a ordenação e o total somem.
const temNovas = () => V.clients.some(c => ok(c.new_offers)), colunas = () => COL.filter(([k]) => k !== 'new_offers' || temNovas());
const S = { period: '30', from: '', to: '', client: '', q: '', min: 0, sort: 'roi', dir: -1, abre: false, novas: false, todas: {} };
let V = null, D = null, vez = 0, corta, volta = null; // V: visão geral; D: detalhe; vez: pedido mais recente
const main = () => $('#conteudo');
const avisa = m => { $('#aviso').textContent = m; };

/* ---------- endereço: #p=30&c=<id>. Voltar e recarregar funcionam. ---------- */
const valeDia = d => /^\d{4}-\d\d-\d\d$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
function erroDatas(a, b) {
  if (!valeDia(a) || !valeDia(b)) return 'Preencha as duas datas.';
  if (a > b) return 'A data inicial precisa vir antes da final.';
  if ((Date.parse(b) - Date.parse(a)) / 864e5 >= 400) return 'Escolha um período de até 400 dias.';
  return '';
}
function leEndereco() {
  const h = new URLSearchParams(location.hash.slice(1)), p = h.get('p'), c = h.get('c') || '';
  S.period = ORDEM.includes(p) ? p : '30';
  if (S.period === 'custom') { const a = h.get('de') || '', b = h.get('ate') || ''; if (erroDatas(a, b)) S.period = '30'; else { S.from = a; S.to = b; } }
  S.client = /^[\w-]{1,64}$/.test(c) ? c : '';
}
function endereco(o = {}) {
  const s = { ...S, ...o }, h = new URLSearchParams({ p: s.period });
  if (s.period === 'custom') { h.set('de', s.from); h.set('ate', s.to); }
  if (s.client) h.set('c', s.client);
  return '#' + h;
}
function intervalo() {
  const t = iso(new Date());
  if (S.period === 'custom') return [S.from, S.to];
  if (S.period === '0') return [t, t];
  if (S.period === '-1') return [add(t, -1), add(t, -1)];
  if (S.period === 'm') return [t.slice(0, 8) + '01', t];
  return [add(t, 1 - Number(S.period)), t];
}
const chave = () => intervalo().join('|');

/* ---------- servidor ---------- */
async function api(path) {
  corta?.abort(); corta = new AbortController();
  let r;
  try { r = await fetch('/api/admin/' + path, { signal: corta.signal, cache: 'no-store' }); }
  catch (e) { if (e.name === 'AbortError') throw e; throw new Error('Não foi possível falar com o servidor. Confira sua internet.'); }
  if (r.status === 401) { main().innerHTML = ''; location.replace('/entrar?aviso=sessao'); return new Promise(() => {}); }
  const j = await r.json().catch(() => null);
  if (!r.ok || !j) { const e = new Error((r.status < 500 && limpo(j?.error)) || 'O servidor não respondeu como esperado.'); e.status = r.status; throw e; }
  return j;
}

async function sair(b) {
  if (b.getAttribute('aria-disabled') === 'true') return;
  b.setAttribute('aria-disabled', 'true'); b.textContent = 'Saindo…'; $('#falhasair').textContent = '';
  try {
    const r = await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Prumo': '1' }, body: '{}' });
    if (!r.ok && r.status !== 401) throw 0;
    main().innerHTML = ''; location.replace('/entrar');
  } catch { b.removeAttribute('aria-disabled'); b.textContent = 'Sair'; $('#falhasair').textContent = 'Você ainda não saiu. Confira sua internet e tente de novo.'; }
}

/* ---------- partes comuns ---------- */
function periodos() {
  const [a, b] = intervalo(), hoje = iso(new Date());
  return `<div class="ctl"><div class="right"><div class="seg" role="group" aria-label="Período">${ORDEM.map(k => `<button type="button" data-per="${k}" aria-pressed="${S.abre ? k === 'custom' : S.period === k}">${PER[k]}</button>`).join('')}</div><button type="button" class="btn" id="atualizar">Atualizar</button></div>
  ${S.abre || S.period === 'custom' ? `<form class="datas" id="datas" novalidate><label>De<input type="date" id="de" value="${a}" max="${hoje}"></label><label>Até<input type="date" id="ate" value="${b}" max="${hoje}"></label><button class="btn pri">Aplicar</button></form><p class="falha" id="falhadatas" role="alert"></p>` : ''}</div>`;
}
const texto = (a, b) => a === b ? `Em ${data(a)}` : `De ${data(a)} a ${data(b)}`;
const item = (n, v, p, k = '') => `<div><dt>${n}</dt><dd class="${k}">${v}</dd><dd>${p}</dd></div>`;
const estado = (t, p, btn = '') => `<section class="card estado"><h2>${t}</h2><p>${p}</p>${btn}</section>`;
const esqueleto = t => `<section class="card" aria-busy="true"><p class="note">${t}</p><div class="esq" aria-hidden="true">${[46, 38, 52, 30, 42, 35].map(w => `<i style="--w:${w}%"></i>`).join('')}</div></section>`;
const ponto = (on, nome) => `<span class="st ${on ? 'on' : 'off'}">${nome}<span class="vh"> ${on ? 'conectada' : 'desconectada'}</span></span>`;
function sinc(c) {
  if (!c.cakto && !c.meta) return 'Nada conectado';
  if (!c.last_sync) return 'Ainda não atualizou';
  const velho = Date.now() - new Date(c.last_sync) > 864e5;
  return `<span${velho ? ' class="velho"' : ''}>${velho ? 'Parado em' : '<span class="at">Atualizado</span>'} ${when(c.last_sync)}</span>`;
}
const falhou = e => e.status === 404 && S.client ? estado('Cliente não encontrado', 'A conta pode ter sido excluída. Volte para a lista para ver os clientes atuais.', `<a class="btn" href="${esc(endereco({ client: '' }))}">Ver todos os clientes</a>`)
  : estado('Não foi possível carregar', esc(e.message), '<button type="button" class="btn pri" id="denovo">Tentar de novo</button>');

/* ---------- ranking ---------- */
// Barras do ROI na mesma escala. Um ROI fora da curva esmagaria as demais: a barra dele é cortada e sinalizada.
function escala(list) {
  const v = list.map(c => c.roi).filter(ok), abs = v.map(Math.abs).sort((a, b) => a - b);
  if (!abs.length) return { z: 50, w: () => 0, corta: () => false };
  const teto = Math.min(abs.at(-1), Math.max(abs[Math.floor((abs.length - 1) * .85)] * 1.6, .01)) || 1;
  const p = Math.min(teto, Math.max(0, ...v)), n = Math.min(teto, Math.max(0, ...v.map(x => -x)));
  const z = !n ? .03 : !p ? .97 : Math.min(.85, Math.max(.15, n / (n + p))), k = Math.min(p ? (1 - z) / p : Infinity, n ? z / n : Infinity);
  return { z: z * 100, w: x => x ? Math.min(Math.abs(x), teto) * k * 100 : 0, corta: x => Math.abs(x) > teto * 1.001 };
}
function linha(c, E) {
  const mt = (l, v, k = '') => `<td role="cell" class="mt ${k}" data-l="${l}">${v}</td>`, r = c.error || c.rank == null ? null : c.roi, tn = temNovas();
  return `<tr role="row"><td role="cell" class="pos">${c.rank == null ? '<span class="vh">Sem posição</span><span aria-hidden="true">–</span>' : `${int(c.rank)}<small>º</small>`}</td>
  <td role="cell" class="cli"><a class="nome" href="${esc(endereco({ client: String(c.id) }))}" data-id="${esc(c.id)}" title="${esc(limpo(c.name))}">${txt(c.name)}</a><span class="mailc">${txt(c.email, '')}</span></td>
  <td role="cell" class="roi"><div class="rv"><b class="${cls(r)}">${ok(r) ? pct(r) : '<span aria-hidden="true">–</span><span class="vh">Sem ROI</span>'}</b>${ok(r) && c.rank != null ? `<span class="bz" style="--z:${E.z}%" aria-hidden="true"><i class="${r < 0 ? 'neg' : ''} ${E.corta(r) ? 'corte' : ''}" style="--w:${E.w(r)}%"></i></span>` : ''}</div></td>
  ${c.error ? colunas().slice(1).map(([k, l]) => mt(l, '–', k === 'new_offers' ? 'nv' : '')).join('') : mt('Lucro', brlc(c.profit), cls(c.profit)) + mt('Faturamento', brlc(c.gross)) + mt('Investimento', brlc(c.adCost) + (c.new_campaigns > 0 ? `<small>${plural(c.new_campaigns, 'campanha nova', 'campanhas novas')}</small>` : '')) + mt('ROAS', num(c.roas)) + mt('Vendas', int(c.sales)) + mt('Ofertas', int(c.offers) + (c.new_offers > 0 ? `<span class="nl">, ${plural(c.new_offers, 'nova', 'novas')}</span>` : '')) + (tn ? mt('Ofertas novas', c.new_offers > 0 ? `<b>${int(c.new_offers)}</b>` : int(c.new_offers), 'nv') : '')}
  <td role="cell" class="con">${ponto(c.cakto, 'Cakto')}${ponto(c.meta, 'Meta')}<small>${sinc(c)}</small></td></tr>`;
}
function ordena(list) {
  const oficial = (a, b) => a.rank == null || b.rank == null ? (a.rank == null) - (b.rank == null) : a.rank - b.rank;
  return [...list].sort((a, b) => {
    if (S.sort === 'roi') return oficial(a, b) * (a.rank != null && b.rank != null ? -S.dir : 1);
    if (S.sort === 'name') return limpo(a.name).localeCompare(limpo(b.name), 'pt-BR') * S.dir;
    const x = a[S.sort], y = b[S.sort];
    if (!ok(x) || !ok(y)) return ok(y) - ok(x) || oficial(a, b);
    return (x - y) * S.dir || oficial(a, b);
  });
}
let falaDepois;
function pintaRanking() {
  const q = semAcento(S.q), achou = V.clients.filter(c => semAcento(c.name + ' ' + c.email).includes(q));
  // Quem deu erro fica: não sabemos quanto investiu, e sumir com ele esconderia o problema.
  const fica = achou.filter(c => !S.min || c.error || c.adCost >= S.min), fora = achou.length - fica.length;
  const com = ordena(fica.filter(c => c.rank != null && !c.error)), sem = ordena(fica.filter(c => c.rank == null && !c.error)), erro = ordena(fica.filter(c => c.error));
  const E = escala(V.clients.filter(c => c.rank != null && !c.error));
  const grupo = (l, t, p) => l.length ? `<tbody role="rowgroup"><tr role="row" class="grupo"><th role="rowheader" scope="rowgroup" colspan="${colunas().length + 3}"><b>${t}</b>${p}</th></tr>${l.map(c => linha(c, E)).join('')}</tbody>` : '';
  const nada = fica.length ? (q || S.min ? 'Nenhum cliente do ranking atende aos filtros.' : 'Nenhum cliente com investimento neste período.') : q ? `Nenhum cliente encontrado para “${txt(S.q)}”${fora ? ' com esse investimento mínimo' : ''}.` : 'Nenhum cliente chega a esse investimento mínimo.';
  const t = $('#ranking'); t.querySelectorAll('tbody').forEach(b => b.remove());
  t.insertAdjacentHTML('beforeend', `<tbody role="rowgroup">${com.map(c => linha(c, E)).join('') || `<tr role="row" class="vz"><td role="cell" colspan="${colunas().length + 3}" class="nada">${nada}</td></tr>`}</tbody>`
    + grupo(sem, 'Sem investimento no período', 'Não gastaram em anúncios, por isso ficam fora do ranking por ROI.') + grupo(erro, 'Sem cálculo agora', 'Houve uma falha ao ler os dados. Tente atualizar em instantes.'));
  t.querySelectorAll('th[data-col]').forEach(th => { const on = th.dataset.col === S.sort; if (on) th.setAttribute('aria-sort', S.dir > 0 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort'); $('.seta', th).textContent = on ? (S.dir > 0 ? ' ↑' : ' ↓') : ''; });
  $('#ordem').value = S.sort + ':' + S.dir;
  const total = plural(V.clients.length, 'cliente', 'clientes'), n = fica.length === V.clients.length ? total : `${int(fica.length)} de ${total}`;
  $('#resumo').innerHTML = `<span>${n}${fora ? `, ${plural(fora, 'oculto', 'ocultos')} por investir menos de ${brl(S.min)}` : ''}</span>${S.sort === 'roi' && S.dir < 0 && !S.min && !q ? '' : '<span>A posição continua sendo a do ranking geral por ROI.</span>'}${S.q || S.min ? '<button type="button" class="lk" id="limpar">Limpar filtros</button>' : ''}`;
  $('#corte').hidden = !com.some(c => E.corta(c.roi));
  clearTimeout(falaDepois); falaDepois = setTimeout(() => avisa('Mostrando ' + n), 400);
}
function desenhaLista() {
  const t = V.totals || {}, falhas = V.clients.filter(c => c.error).length;
  const cab = `<div class="cab lst"><div><h1 tabindex="-1">Clientes</h1><p class="note">${texto(...V.chave.split('|'))}${V.updated_at ? `. Calculado em ${when(V.updated_at)}` : ''}</p></div>${periodos()}</div>`;
  if (!V.clients.length) { main().innerHTML = cab + estado('Nenhum cliente ainda', 'Quando alguém criar uma conta no Prumofy, ela aparece aqui com faturamento, investimento e ROI.'); avisa('Nenhum cliente ainda'); return; }
  if (S.sort === 'new_offers' && !temNovas()) { S.sort = 'roi'; S.dir = -1; }
  const op = [...colunas().flatMap(([k, n]) => [[k + ':-1', n + (k === 'roi' ? ', maior primeiro (ranking)' : ', maior primeiro')], [k + ':1', n + ', menor primeiro']]), ['name:1', 'Nome, de A a Z'], ['name:-1', 'Nome, de Z a A']];
  const th = (k, n, c = '') => `<th role="columnheader" scope="col" class="${c}" data-col="${k}"><button type="button" data-sort="${k}">${n}<span class="seta" aria-hidden="true"></span></button></th>`;
  main().innerHTML = `${cab}
  ${V.partial || falhas ? `<div class="alert">${falhas ? `Não foi possível calcular ${plural(falhas, 'cliente', 'clientes')}. Os totais não incluem ${falhas === 1 ? 'essa conta' : 'essas contas'}.` : 'Parte dos dados ainda não chegou. Os números abaixo podem mudar.'}</div>` : ''}
  <dl class="tot ger${ok(t.new_offers) ? ' par' : ''}" aria-label="Totais de todos os clientes">${item('Faturamento', brl(t.gross), 'Vendas aprovadas')}${item('Investimento', brl(t.adCost), 'Anúncios com imposto da Meta')}${item('Lucro', brl(t.profit), 'Já com impostos e despesas', cls(t.profit))}${item('ROI geral', pct(t.roi), 'De todos os clientes juntos', cls(t.roi))}${ok(t.new_offers) ? item('Ofertas novas', int(t.new_offers), 'Primeira venda no período') : ''}${item('Clientes', int(t.clients), `${int(t.connected)} com conta conectada`)}</dl>
  <section class="card rk" aria-labelledby="trk"><div class="filtros"><h2 id="trk">Ranking por ROI</h2>
  <label class="ord">Ordenar por<select id="ordem">${op.map(([v, n]) => `<option value="${v}">${n}</option>`).join('')}</select></label>
  <label class="inv">Investimento mínimo<input type="text" id="min" inputmode="decimal" autocomplete="off" placeholder="Ex.: R$ 1.000" value="${S.min ? num(S.min / 100, S.min % 100 ? 2 : 0) : ''}"></label>
  <label>Buscar cliente<input type="search" id="q" autocomplete="off" placeholder="Nome ou e-mail" value="${esc(S.q)}"></label></div>
  <div class="resumo" id="resumo"></div>
  <table class="rkt" id="ranking" role="table"><caption class="vh">Clientes por ROI. A posição é sempre a do ranking geral.</caption><thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col" class="pos"><span class="vh">Posição</span></th>${th('name', 'Cliente', 'cli')}${colunas().map(([k, n]) => k === 'new_offers' ? th(k, '<span class="vh">Ofertas </span>Novas', 'nv') : th(k, n, k === 'roi' ? 'roi' : '')).join('')}<th role="columnheader" scope="col" class="con">Conexões</th></tr></thead></table></section>
  <p class="pe">ROI é o lucro dividido pelo que foi investido em anúncios, imposto da Meta e despesas: o mesmo número que o cliente vê no painel dele. ROI alto com investimento muito baixo pode enganar; use o investimento mínimo para comparar contas de porte parecido.<span id="corte" hidden> Barra com um corte passa da escala.</span></p>`;
  pintaRanking();
}

/* ---------- detalhe ---------- */
const LN = [['gross', 'Faturamento', 'c2'], ['adCost', 'Investimento', 'c3'], ['profit', 'Lucro', 'c1']];
function grafico(days, W) {
  if (days.length < 2) return '<p class="note">Escolha um período com mais de um dia para ver a evolução.</p>';
  const H = innerWidth <= 760 ? 240 : 300, L = 52, B = 28, T = 10, all = days.flatMap(d => LN.map(l => d[l[0]] || 0)), hi0 = Math.max(0, ...all), lo0 = Math.min(0, ...all);
  if (hi0 === lo0) return '<p class="note">Nenhuma venda ou investimento neste período.</p>';
  const raw = (hi0 - lo0) / 4, p = 10 ** Math.floor(Math.log10(raw)), st = [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= raw * .999);
  const hi = Math.ceil(hi0 / st) * st, lo = Math.floor(lo0 / st) * st, n = days.length, w = (W - L - 28) / (n - 1), y = v => T + (hi - v) / (hi - lo) * (H - T - B), x = i => L + 8 + i * w, cada = Math.ceil(n / Math.max(2, Math.floor((W - L) / 76)));
  let g = ''; for (let v = lo; v <= hi + st / 2; v += st) g += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--${Math.abs(v) < st / 2 ? 'mute' : 'line'})"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${(v / 100).toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })}</text>`;
  return `<svg class="plot" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Faturamento, investimento e lucro por dia. Os números estão na tabela logo abaixo.">${g}${LN.map(([k, , c]) => `<path d="M${days.map((d, i) => `${x(i).toFixed(1)} ${y(d[k] || 0).toFixed(1)}`).join('L')}" fill="none" stroke="var(--${c})" stroke-width="${k === 'profit' ? 3 : 2}" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}
  ${days.map((d, i) => `${i % cada ? '' : `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${br(d.day)}</text>`}<rect class="hit" x="${x(i) - w / 2}" y="${T}" width="${w}" height="${H - T - B}" data-tip="${data(d.day)}\nFaturamento ${brl(d.gross)}\nInvestimento ${brl(d.adCost)}\nLucro ${brl(d.profit)}"/>`).join('')}</svg>`;
}
const desenhaGrafico = () => { const g = $('#graf'); if (g && D) g.innerHTML = grafico(D.days || [], Math.max(240, Math.floor(g.clientWidth))); };
const TOPO = 10;
const cabec = l => `<thead role="rowgroup"><tr role="row">${l.map(n => `<th role="columnheader" scope="col">${n}</th>`).join('')}</tr></thead>`;
const cel = (l, v, k = '') => `<td role="cell" data-l="${l}" class="${k}">${v}</td>`;
const nova = on => on ? '<span class="nova">Nova</span>' : '';
const mais = (k, n) => n > TOPO ? `<button type="button" class="btn mais" data-mais="${k}" aria-expanded="${!!S.todas[k]}">${S.todas[k] ? 'Mostrar menos' : `Mostrar todas (${int(n)})`}</button>` : '';
function tabOfertas() {
  const l = (D.offers || []).filter(o => !S.novas || o.is_new).sort((a, b) => b.gross - a.gross);
  if (!l.length) return '<p class="note">Nenhuma oferta vendida neste período.</p>';
  return `<table class="lista" role="table"><caption class="vh">Ofertas vendidas no período, da que mais fatura para a que menos fatura</caption>${cabec(['Oferta', 'Faturamento', 'Líquido', 'Itens', 'Primeira venda', 'Última venda'])}<tbody role="rowgroup">${(S.todas.o ? l : l.slice(0, TOPO)).map(o => `<tr role="row"><td role="cell" class="n">${nova(o.is_new)}<b>${txt(o.name)}</b></td>${cel('Faturamento', brl(o.gross))}${cel('Líquido', brl(o.net))}${cel('Itens', int(o.items))}${cel('Primeira venda', data(o.first_sale))}${cel('Última venda', data(o.last_sale))}</tr>`).join('')}</tbody></table>${mais('o', l.length)}`;
}
function tabCampanhas() {
  const l = [...(D.campaigns || [])].sort((a, b) => ok(b.roi) - ok(a.roi) || b.roi - a.roi || b.profit - a.profit);
  if (!l.length) return '<p class="note">Nenhuma campanha com gasto ou venda neste período.</p>';
  const sit = c => c.effective_status === 'ACTIVE' ? 'Ativa' : c.status === 'ACTIVE' ? 'Ativa, sem veicular' : !c.status ? '' : c.status === 'UNKNOWN' ? 'Situação desconhecida' : 'Pausada';
  return `<table class="lista" role="table"><caption class="vh">Campanhas no período, do maior ROI para o menor</caption>${cabec(['Campanha', 'ROI', 'Lucro', 'Faturamento', 'Investimento', 'Vendas', 'Primeiro gasto'])}<tbody role="rowgroup">${(S.todas.c ? l : l.slice(0, TOPO)).map(c => `<tr role="row"><td role="cell" class="n">${nova(c.is_new)}<b>${txt(c.name)}</b><small>${sit(c)}</small></td>${cel('ROI', pct(c.roi), cls(c.roi))}${cel('Lucro', brl(c.profit), cls(c.profit))}${cel('Faturamento', brl(c.gross))}${cel('Investimento', brl(c.adCost))}${cel('Vendas', int(c.sales))}${cel('Primeiro gasto', data(c.first_spend))}</tr>`).join('')}</tbody></table>${mais('c', l.length)}`;
}
function desenhaCliente() {
  const c = D.client, t = D.total || {}, p = D.previous || {}, novas = (D.offers || []).filter(o => o.is_new).length, nc = (D.campaigns || []).filter(x => x.is_new).length;
  const v = V?.chave === chave() ? V.clients.find(x => x.id === c.id) : null, e = { ...v, ...c };
  const vs = (a, b) => !b || !ok(a) ? 'Sem período anterior para comparar' : `${a >= b ? 'Subiu' : 'Caiu'} ${num(Math.abs(a / b - 1) * 100, 0)}% ante o período anterior`;
  const dif = ok(t.profit) && (p.gross || p.spend) ? `${brl(Math.abs(t.profit - p.profit))} ${t.profit < p.profit ? 'pior' : 'melhor'} que antes` : 'Sem período anterior para comparar';
  main().innerHTML = `<a class="volta" href="${esc(endereco({ client: '' }))}">Todos os clientes</a><div class="cab"><div><h1 tabindex="-1">${txt(c.name)}</h1><div class="ficha"><span>${txt(c.email, '')}</span>${c.created_at ? `<span>Cliente desde ${data(c.created_at)}</span>` : ''}${v?.rank != null ? `<span>${int(v.rank)}º lugar no ranking por ROI</span>` : ''}${'cakto' in e || 'meta' in e ? `${ponto(e.cakto, 'Cakto')}${ponto(e.meta, 'Meta')}<span>${sinc(e)}</span>` : ''}</div><p class="note">${texto(...intervalo())}</p></div>${periodos()}</div>
  <div class="det">${D.partial ? '<div class="alert">Parte dos dados deste cliente ainda não chegou. Os números podem mudar.</div>' : ''}
  <dl class="tot" aria-label="Resultado do cliente no período">${item('ROI', pct(t.roi), ok(p.roi) ? `Antes: ${pct(p.roi)}` : 'Sem ROI no período anterior', cls(t.roi))}${item('Lucro', brl(t.profit), dif, cls(t.profit))}${item('Faturamento', brl(t.gross), vs(t.gross, p.gross))}${item('Investimento', brl(t.adCost), vs(t.spend, p.spend))}${item('ROAS', num(t.roas), ok(t.breakeven) ? `Empata em ${num(t.breakeven)}` : 'Sem vendas para comparar')}${item('Vendas', int(t.sales), ok(t.cpa) ? `${brl(t.cpa)} por venda` : 'Sem custo por venda')}</dl>
  <section class="card"><div class="head"><h2>Evolução por dia</h2><div class="leg">${LN.map(l => `<span><i style="background:var(--${l[2]})"></i>${l[1]}</span>`).join('')}</div></div><div id="graf"></div>${(D.days || []).length > 1 ? `<details><summary>Ver os números de cada dia</summary><div class="rolavel" tabindex="0" role="region" aria-label="Números por dia"><table><thead><tr><th scope="col">Dia</th>${LN.map(l => `<th scope="col">${l[1]}</th>`).join('')}</tr></thead><tbody>${[...D.days].reverse().map(d => `<tr><td>${data(d.day)}</td><td>${brl(d.gross)}</td><td>${brl(d.adCost)}</td><td class="${cls(d.profit)}">${brl(d.profit)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}</section>
  <section class="card"><div class="head"><div><h2>Ofertas</h2><p class="note">${novas ? `${plural(novas, 'nova', 'novas')}, com a primeira venda dentro do período` : 'Nenhuma oferta nova no período'}</p></div>${novas ? `<label class="marca"><input type="checkbox" id="novas" ${S.novas ? 'checked' : ''}>Só as novas</label>` : ''}</div><div id="ofertas">${tabOfertas()}</div></section>
  <section class="card"><div class="head"><div><h2>Campanhas</h2><p class="note">${nc ? `${plural(nc, 'nova', 'novas')} no período. ` : ''}O lucro por campanha não desconta as despesas gerais</p></div></div><div id="campanhas">${tabCampanhas()}</div></section></div>`;
  desenhaGrafico();
}

/* ---------- carregar ---------- */
async function carrega({ foco, forcar } = {}) {
  const eu = ++vez, [a, b] = intervalo(), q = `from=${a}&to=${b}`, id = S.client;
  const titulo = t => { document.title = t + ' | Administração do Prumofy'; };
  const focaTitulo = () => $('h1')?.focus({ preventScroll: true });
  const moldura = (t, corpo) => { main().innerHTML = `${id ? `<a class="volta" href="${esc(endereco({ client: '' }))}">Todos os clientes</a>` : ''}<div class="cab"><div><h1 tabindex="-1">${t}</h1><p class="note">${texto(a, b)}</p></div>${periodos()}</div>${corpo}`; };
  // Redesenhar apaga o elemento com foco: devolve ao equivalente, se existir.
  const comFoco = desenha => {
    const el = document.activeElement, dentro = main().contains(el) && el !== main(), sel = el?.dataset?.per ? `[data-per="${el.dataset.per}"]` : el?.id ? '#' + el.id : '';
    desenha(); if (dentro) { const novo = sel && $(sel); if (novo) novo.focus({ preventScroll: true }); else focaTitulo(); }
  };
  $('#tip').hidden = true;
  if (!id && !forcar && V?.chave === chave()) { corta?.abort(); D = null; titulo('Clientes'); desenhaLista(); if (foco) focaTitulo(); return; }
  // Troca de período na mesma tela: mantém os números antigos esmaecidos até os novos chegarem.
  const mesmo = id && D?.client?.id === id, bloco = id ? mesmo && $('.det') : V && $('.rk');
  const nome = id ? limpo(mesmo ? D.client.name : V?.clients.find(c => c.id === id)?.name) || 'Cliente' : 'Clientes';
  if (bloco) { bloco.setAttribute('aria-busy', 'true'); document.querySelectorAll('[data-per]').forEach(x => x.setAttribute('aria-pressed', x.dataset.per === S.period)); }
  else comFoco(() => moldura(txt(nome), esqueleto(id ? 'Calculando os números do cliente…' : 'Calculando os números dos clientes…')));
  if (foco) focaTitulo();
  titulo(nome); avisa('Carregando');
  try {
    const r = await api(id ? `client?id=${encodeURIComponent(id)}&${q}` : `overview?${q}`);
    if (eu !== vez) return;
    if (id) { if (!r.client) throw new Error('O servidor não respondeu como esperado.'); D = r; titulo(limpo(r.client.name) || 'Cliente'); comFoco(desenhaCliente); avisa('Números do cliente atualizados'); }
    else { D = null; V = { ...r, clients: Array.isArray(r.clients) ? r.clients : [], chave: `${a}|${b}` }; comFoco(desenhaLista); }
  } catch (e) {
    if (eu !== vez || e.name === 'AbortError') return;
    if (id) D = null; else V = null;
    moldura(txt(nome), falhou(e)); avisa('Não foi possível carregar'); $('.estado .btn')?.focus({ preventScroll: true });
  }
}
// Vazio ou inválido = sem filtro. Aceita 1500, 1.500 e 1.500,50.
function leMin(el) {
  const s = el.value.replace(/R\$|\s/g, ''), n = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/\.(?=\d{3}(\D|$))/g, ''), bom = !s || /^\d+(\.\d*)?$/.test(n);
  el.setAttribute('aria-invalid', String(!bom)); S.min = bom && s ? Math.round(Number(n) * 100) : 0;
}
function vaiPara(o) { const h = endereco(o); if (h === location.hash) carrega({ forcar: true }); else location.hash = h; }
function aoNavegar() {
  const de = S.client, altura = volta?.y ?? 0; leEndereco(); S.abre = false;
  if (de === S.client) return carrega();
  if (S.client) { S.novas = false; S.todas = {}; D = null; carrega({ foco: true }); scrollTo(0, 0); return; }
  carrega({ foco: true });
  const l = volta && [...document.querySelectorAll('.nome')].find(x => x.dataset.id === volta.id);
  if (l) { scrollTo(0, altura); l.focus({ preventScroll: true }); } else scrollTo(0, 0);
}

document.addEventListener('click', e => {
  const b = e.target.closest?.('button,a'); if (!b) return;
  if (b.classList.contains('pular')) { e.preventDefault(); main().focus(); } // o hash é da navegação
  else if (b.classList.contains('nome')) volta = { id: b.dataset.id, y: scrollY };
  else if (b.id === 'tema') { const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = t; store('prumo_tema', t); }
  else if (b.id === 'sair') sair(b);
  else if (b.id === 'atualizar' || b.id === 'denovo') carrega({ forcar: true });
  else if (b.id === 'limpar') { S.q = ''; S.min = 0; $('#q').value = ''; $('#min').value = ''; $('#min').removeAttribute('aria-invalid'); pintaRanking(); $('#q').focus(); }
  else if (b.dataset.per === 'custom') { if (!S.abre && S.period !== 'custom') { S.abre = true; $('.ctl').outerHTML = periodos(); } $('#de').focus(); }
  else if (b.dataset.per) { if (S.abre) { S.abre = false; $('.ctl').outerHTML = periodos(); $(`[data-per="${b.dataset.per}"]`).focus(); } if (S.period !== b.dataset.per) vaiPara({ period: b.dataset.per }); }
  else if (b.dataset.sort) { const k = b.dataset.sort; S.dir = S.sort === k ? -S.dir : k === 'name' ? 1 : -1; S.sort = k; pintaRanking(); }
  else if (b.dataset.mais) { const k = b.dataset.mais; S.todas[k] = !S.todas[k]; $(k === 'o' ? '#ofertas' : '#campanhas').innerHTML = k === 'o' ? tabOfertas() : tabCampanhas(); $(`[data-mais="${k}"]`).focus({ preventScroll: !!S.todas[k] }); }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { S.q = e.target.value; pintaRanking(); } else if (e.target.id === 'min') { leMin(e.target); pintaRanking(); } });
document.addEventListener('change', e => {
  if (e.target.id === 'ordem') { const [k, d] = e.target.value.split(':'); S.sort = k; S.dir = Number(d); pintaRanking(); }
  else if (e.target.id === 'novas') { S.novas = e.target.checked; $('#ofertas').innerHTML = tabOfertas(); }
});
document.addEventListener('submit', e => {
  e.preventDefault(); if (e.target.id !== 'datas') return;
  const a = $('#de').value, b = $('#ate').value, m = erroDatas(a, b); $('#falhadatas').textContent = m;
  if (m) return $(!a || (b && a > b) ? '#de' : '#ate').focus();
  vaiPara({ period: 'custom', from: a, to: b });
});
const dica = e => { const h = e.target.closest?.('[data-tip]'), t = $('#tip'); if (!t) return; t.hidden = !h; if (h) { t.textContent = h.dataset.tip; t.style.left = Math.max(8, Math.min(e.clientX + 14, innerWidth - t.offsetWidth - 8)) + 'px'; t.style.top = Math.max(8, e.clientY - t.offsetHeight - 12) + 'px'; } };
document.addEventListener('pointermove', dica); document.addEventListener('pointerdown', dica);
addEventListener('scroll', () => { const t = $('#tip'); if (t) t.hidden = true; }, { passive: true });
let rz; addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(desenhaGrafico, 120); });
addEventListener('hashchange', aoNavegar);
document.addEventListener('DOMContentLoaded', () => { leEndereco(); carrega(); });
})();
