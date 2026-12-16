(() => {
const $ = (s, r = document) => r.querySelector(s), app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const brl = (c, d = 2) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: d, maximumFractionDigits: d });
const num = (v, d = 2) => v == null ? '–' : v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = v => v == null ? '–' : num(v * 100, 1) + '%';
const EMPTY = '<p class="empty" aria-label="Sem dados">—</p>';
const cls = v => v < 0 ? 'loss' : 'gain';
const now = () => window.PREVIEW_DAY ? new Date(window.PREVIEW_DAY + 'T15:00:00Z') : new Date();
const iso = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
const add = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const br = d => d.slice(8) + '/' + d.slice(5, 7);
const when = t => t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'nunca';
const MARK = '<svg class="mark" viewBox="0 0 64 64" role="img" aria-label="Prumofy" fill="currentColor"><path fill-rule="evenodd" d="M8 6A2 2 0 0 1 10 4L26.5 4L26.5 11L18 19.5L29 42L40 19.5L31.5 11L31.5 4L35 4A21 21 0 0 1 56 25A21 21 0 0 1 35 46L29 46L29 58A2 2 0 0 1 27 60L10 60A2 2 0 0 1 8 58Z"/><path class="bob" d="M29 12.5L22.6 19.6L29 34.2L35.4 19.6Z"/></svg>';
const ic = d => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = { result: ic('<path d="M4 19V5M4 19h16M8 15l4-5 3 3 5-7"/>'), camps: ic('<path d="M4 10v4h3l8 4V6l-8 4zM18.5 9.5a4 4 0 0 1 0 5M8 14l1.5 5"/>'), rules: ic('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  costs: ic('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9.5 8h5M9.5 12h5"/>'), conn: ic('<path d="M9 7V3M15 7V3M6 7h12v4a6 6 0 0 1-12 0zM12 17v4"/>'), conta: ic('<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>'), admin: ic('<path d="M12 3l7.5 3v5.5c0 4.5-3 8-7.5 9.5-4.5-1.5-7.5-5-7.5-9.5V6zM9 12l2.2 2.2L15.5 10"/>'), theme: ic('<circle cx="12" cy="12" r="8"/><path d="M12 4v16a8 8 0 0 0 0-16z" fill="currentColor"/>') };
const X = { cash: ic('<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/>'), ads: ICON.camps, target: ic('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><path d="M12 12l6-6"/>'), cart: ic('<path d="M3 4h2.5l2 11h10l2-8H6.4"/><circle cx="9" cy="19" r="1.2"/><circle cx="16.5" cy="19" r="1.2"/>'),
  tag: ic('<path d="M4 4h8l8 8-8 8-8-8z"/><circle cx="8.5" cy="8.5" r="1"/>'), pct: ic('<path d="M6 18L18 6"/><circle cx="7.5" cy="7.5" r="2.3"/><circle cx="16.5" cy="16.5" r="2.3"/>'), clock: ic('<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>'), roi: ic('<path d="M4 17l5-6 4 3 7-8M15 6h5v5"/>') };
const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
document.documentElement.dataset.theme = store('prumo_tema') || 'dark';
const TABS = { result: 'Resultado', camps: 'Campanhas', rules: 'Regras', costs: 'Despesas', conn: 'Conexões', conta: 'Minha conta' };
const LV = { campaign: 'Campanhas', adset: 'Conjuntos', ad: 'Anúncios' };
let metaReturn = new URLSearchParams(location.search).get('meta');
const S = { tab: metaReturn ? 'conn' : 'result', period: '7', from: '', to: '', level: 'campaign', sort: 'profit', dir: 1, q: '', cfg: null };

// Sem sessão não há o que mostrar: sai da tela e não volta pelo botão Voltar. O auth.js traduz o aviso.
const leave = why => { app.innerHTML = ''; location.replace('/entrar' + (why ? '?aviso=' + why : '')); };
async function api(path, body) {
  if (window.PREVIEW) return window.PREVIEW(path, body);
  const r = await fetch('/api/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Prumo': '1' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({ error: 'O servidor não respondeu como esperado.' }));
  if (r.status === 401) { leave('sessao'); return new Promise(() => {}); }
  if (!r.ok) throw new Error(j.error);
  return j;
}
let tt; const toast = m => { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('show'), 4500); };
const busy = async (btn, fn) => { if (btn) btn.disabled = true; try { return await fn(); } catch (e) { toast(e.message); } finally { if (btn) btn.disabled = false; } };
function ask(title, msg, ok, danger) {
  const d = $('#dlg');
  d.innerHTML = `<h2>${esc(title)}</h2><p>${esc(msg)}</p><div class="bar"><button class="btn ${danger ? 'stop' : 'pri'}" value="1">${esc(ok)}</button><button class="btn" value="0">Cancelar</button></div>`;
  return new Promise(res => { d.onclose = () => res(d.returnValue === '1'); d.returnValue = ''; d.querySelectorAll('button').forEach(b => b.onclick = () => d.close(b.value)); d.showModal(); });
}

function range() {
  const t = iso(now());
  if (S.period === 'custom') return [S.from, S.to];
  if (S.period === '0') return [t, t];
  if (S.period === '-1') return [add(t, -1), add(t, -1)];
  if (S.period === 'm') return [t.slice(0, 8) + '01', t];
  return [add(t, 1 - Number(S.period)), t];
}
// Conta nova, sem nada conectado e sem nenhum dado recebido. Em LOCAL e DEMO não há conta.
const blank = c => c.account && CONTA && !c.meta.accounts.length && !c.cakto.secret && !c.kiwify?.connected && !c.hotmart?.connected &&
  !c.meta.last && !c.cakto.last && !c.cakto.last_webhook && !c.kiwify?.last_webhook && !c.hotmart?.last;
const DATA = ['result', 'camps'];
const PER = { 0: 'Hoje', '-1': 'Ontem', 7: '7 dias', 30: '30 dias', m: 'Este mês', custom: 'Escolher datas' };
const PTXT = { 0: 'hoje', '-1': 'ontem', 7: 'nos últimos 7 dias', 30: 'nos últimos 30 dias', m: 'neste mês', custom: 'no período' };
const periods = () => `<div class="right">${S.period === 'custom' ? `<input type="date" aria-label="De" id="from" value="${S.from}"><input type="date" aria-label="Até" id="to" value="${S.to}">` : ''}<div class="seg" role="group" aria-label="Período">${['0', '-1', '7', '30', 'm', ...(window.PREVIEW ? [] : ['custom'])].map(k => `<button data-per="${k}" aria-pressed="${S.period === k}">${k === 'custom' ? 'Datas' : PER[k]}</button>`).join('')}</div></div>`;

// `tab`: quem esperou dados diz para qual aba eram. Se a pessoa já mudou de aba, não desenha por cima.
function shell(html, tab) {
  if (tab && tab !== S.tab) return;
  if (!window.PREVIEW) document.title = TABS[S.tab] + ' | Prumofy';
  const c = S.cfg, mine = c.account && CONTA, first = blank(c) && DATA.includes(S.tab), err = [c.meta.error && 'Meta: ' + c.meta.error,
    c.cakto.error && 'Cakto: ' + c.cakto.error, c.kiwify?.error && 'Kiwify: ' + c.kiwify.error,
    c.hotmart?.error && 'Hotmart: ' + c.hotmart.error].filter(Boolean);
  const checkout = c.cakto.secret || c.kiwify?.connected || c.hotmart?.connected;
  const todo = !c.meta.token || !c.meta.accounts.length || !checkout;
  const link = (k, t = TABS[k]) => `<button data-tab="${k}" ${S.tab === k ? 'aria-current="page"' : ''}>${ICON[k]}<span>${t}</span></button>`;
  const dot = (ok, n, t) => `<span class="st ${ok ? 'on' : ''}">${n}<em>${ok ? when(t) : 'desconectada'}</em></span>`;
  app.innerHTML = `<aside class="side"><div class="logo">${MARK}<span>prumofy</span></div><nav aria-label="Seções"${mine ? ' class="seis"' : ''}><h6>Análise</h6>${link('result')}${link('camps')}<h6>Gestão</h6>${link('rules')}${link('costs')}${link('conn')}${mine ? link('conta', '<span class="mn">Minha </span><span class="ct">conta</span>') : ''}</nav>
  <div class="foot">${dot(c.meta.token && !c.meta.error, 'Meta', c.meta.last)}${dot(checkout, 'Checkout', c.cakto.last || c.hotmart?.last || c.kiwify?.last_webhook)}${mine && c.account.admin === true ? `<a class="adm" href="/admin">${ICON.admin}Administração</a>` : ''}<button id="theme">${ICON.theme}Mudar tema</button></div></aside>
  <main><div class="bartop"><div class="ttl">${MARK}<h1>${TABS[S.tab]}</h1></div><div class="right">${first || S.tab === 'conta' ? '' : `${DATA.includes(S.tab) ? periods() : ''}<button class="btn pri" id="sync">Atualizar</button>`}</div></div>
  ${err.map(e => `<div class="alert" role="alert">${esc(e)}</div>`).join('')}${todo && !first && !['conn', 'conta'].includes(S.tab) ? '<div class="alert">Falta conectar suas contas. <button data-tab="conn">Abrir Conexões</button></div>' : ''}${[c.cakto.running && 'vendas da Cakto', c.kiwify?.running && 'vendas da Kiwify', c.hotmart?.running && 'vendas da Hotmart', c.meta.running && 'gastos da Meta'].filter(Boolean).length ? `<div class="alert" role="status">Buscando ${[c.cakto.running && 'vendas da Cakto', c.kiwify?.running && 'vendas da Kiwify', c.hotmart?.running && 'vendas da Hotmart', c.meta.running && 'gastos da Meta'].filter(Boolean).join(' e ')}. Os números vão se completando sozinhos.</div>` : ''}${DATA.includes(S.tab) && c.importing?.length ? `<div class="alert" role="status">Importando o histórico de 2 anos (${c.importing.map(k => ({ cakto: 'Cakto', hotmart: 'Hotmart', meta: 'Meta' })[k]).join(', ')}). O lucro de períodos antigos ainda está incompleto.</div>` : ''}${html}</main>`;
}

// Cascata: cada coluna começa onde a anterior parou, até sobrar o lucro.
function cascade(t, has = true) {
  if (!has) return EMPTY;
  const st = [['Vendido', t.sold, 1], ['Reembolsos', -t.refunds - t.refundCost], ['Em disputa', -t.dispute], ['Taxas', -t.platform], ['Imposto', -t.revTax], ['Anúncios', -t.spend], ['Imp. Meta estimado', -t.adTax], ['Despesas', -t.expenses]].filter((x, i) => !i || x[1]);
  let run = 0; const b = st.map(([n, v]) => { const a = run; run += v; return [n, v, a, run, 'mute']; }); b[0][4] = 'ink'; b.push(['Lucro', t.profit, 0, t.profit, t.profit < 0 ? 'loss' : 'gain']);
  const hi = Math.max(1, ...b.map(x => Math.max(x[2], x[3]))), lo = Math.min(0, ...b.map(x => Math.min(x[2], x[3])));
  if (innerWidth < 760) { const w = v => v / (hi - lo) * 100; return `<div class="split">${b.map(([n, v, x, y, c]) => `<div><span>${n}</span><b class="${c === 'gain' || c === 'loss' ? c : ''}">${brl(v)}</b><span style="grid-column:1/-1;height:8px;position:relative;background:var(--up);border-radius:4px"><em style="position:absolute;height:8px;border-radius:4px;left:${w(Math.min(x, y) - lo)}%;width:max(3px,${w(Math.abs(y - x))}%);background:var(--${c})"></em></span></div>`).join('')}</div>`; }
  const W = 660, H = 440, T = 26, B = 30, y = v => T + (hi - v) / (hi - lo) * (H - T - B), sw = W / b.length, bw = Math.min(60, sw - 18);
  return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Do vendido ao lucro">${b.map(([n, v, a, z, c], i) => { const x = sw * i + (sw - bw) / 2, top = y(Math.max(a, z)), h = Math.max(3, Math.abs(y(a) - y(z)));
    return `${i < b.length - 1 ? `<line x1="${x + bw}" x2="${x + sw}" y1="${y(z)}" y2="${y(z)}" stroke="var(--line)" stroke-width="1.5"/>` : ''}<rect x="${x}" y="${top}" width="${bw}" height="${h}" rx="${Math.min(6, h / 2)}" fill="var(--${c})"/><text class="val" x="${x + bw / 2}" y="${top - 8}" text-anchor="middle">${brl(v, 0)}</text><text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${n}</text><rect class="hit" x="${sw * i}" y="0" width="${sw}" height="${H}" data-tip="${n}\n${brl(v)}"/>`; }).join('')}</svg>`;
}
// Lucro acumulado, desenhado dentro do painel principal. Ocupa toda a altura que sobrar.
function trail(days, has = true) {
  if (!has || days.length < 2) return '';
  let a = 0; const c = days.map(d => a += d.profit), W = 1000, H = 200, hi = Math.max(0, ...c), lo = Math.min(0, ...c), y = v => 14 + (hi - v) / ((hi - lo) || 1) * 138, x = i => i / (c.length - 1) * W;
  const pts = c.map((v, i) => `${x(i)} ${y(v)}`).join('L'), w = W / c.length;
  return `<div class="trail"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Lucro acumulado dia a dia"><path d="M0 ${H}L${pts}L${W} ${H}Z" fill="#fff" fill-opacity=".16"/><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" stroke="#fff" stroke-opacity=".45" stroke-dasharray="3 5" vector-effect="non-scaling-stroke"/><path d="M${pts}" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${c.map((v, i) => `<rect class="hit" x="${i * w}" y="0" width="${w}" height="${H}" data-tip="${br(days[i].day)}\nNo dia ${brl(days[i].profit)}\nAcumulado ${brl(v)}"/>`).join('')}</svg><span>Lucro acumulado de ${br(days[0].day)} a ${br(days.at(-1).day)}</span></div>`;
}
const spark = (days, k, c) => { if (days.length < 2) return ''; const v = days.map(d => d[k] || 0), hi = Math.max(...v), lo = Math.min(0, ...v), P = v.map((x, i) => `${i / (v.length - 1) * 100} ${30 - (x - lo) / ((hi - lo) || 1) * 27}`).join('L');
  return `<svg class="spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true"><path d="M0 32L${P}L100 32Z" fill="${c}" fill-opacity=".14"/><path d="M${P}" fill="none" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`; };
const kpi = (icon, label, value, sub = '', chart = '', c = '') => `<section class="card kpi"><h2><i>${X[icon]}</i>${label}</h2><div class="kv ${c}">${value}</div><p class="note">${sub}</p>${chart}</section>`;
const meter = t => { const m = Math.max(t.roas || 0, t.breakeven || 0, .5) * 1.2; return t.roas == null ? '' : `<div class="meter"><i style="width:${t.roas / m * 100}%;background:var(--${t.roas >= t.breakeven ? 'gain' : 'loss'})"></i>${t.breakeven ? `<b style="left:${t.breakeven / m * 100}%"></b>` : ''}</div>`; };
const LN = [['gross', 'Vendido', 'c2'], ['adCost', 'Anúncios', 'c3'], ['profit', 'Lucro', 'c1']];
function lines(days, has = true) {
  if (!has) return EMPTY;
  if (days.length < 2) return '<p class="note">Escolha um período com mais de um dia para ver a evolução.</p>';
  const W = innerWidth < 760 ? 560 : 740, H = 345, L = 58, B = 30, T = 12, all = days.flatMap(d => LN.map(l => d[l[0]])).concat(days.some(d => LN.some(l => d[l[0]])) ? [] : 40000), raw = Math.max(1, Math.max(0, ...all) - Math.min(0, ...all)) / 4, p = 10 ** Math.floor(Math.log10(raw)), st = [1, 2, 2.5, 5, 10].map(x => x * p).find(x => x >= raw);
  const hi = Math.ceil(Math.max(0, ...all) / st) * st, lo = Math.floor(Math.min(0, ...all) / st) * st, y = v => T + (hi - v) / (hi - lo) * (H - T - B), n = days.length, x = i => L + 14 + i / (n - 1) * (W - L - (innerWidth < 760 ? 44 : 34)), ev = Math.ceil(n / (innerWidth < 760 ? 4 : 9)), w = (W - L) / n;
  let g = ''; for (let v = lo; v <= hi + 1; v += st) g += `<line x1="${L}" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--${Math.abs(v) < 1 ? 'mute' : 'line'})"/><text x="${L - 10}" y="${y(v) + 4}" text-anchor="end">${(v / 100).toLocaleString('pt-BR', { notation: 'compact', maximumFractionDigits: 1 })}</text>`;
  // Curva monotônica: suaviza sem inventar picos entre os dias.
  const curve = k => { const v = days.map(d => y(d[k])), dx = x(1) - x(0), m = v.map((_, i) => { if (!i || i === n - 1) return 0; const a = v[i] - v[i - 1], b = v[i + 1] - v[i]; return a * b <= 0 ? 0 : 2 * a * b / (a + b); }); return v.map((q, i) => i ? `C${x(i - 1) + dx / 3} ${v[i - 1] + m[i - 1] / 3} ${x(i) - dx / 3} ${q - m[i] / 3} ${x(i)} ${q}` : `M${x(0)} ${q}`).join(''); };
  return `<svg class="plot" viewBox="0 0 ${W} ${H}" role="img" aria-label="Vendido, anúncios e lucro por dia">${g}<path d="${curve('gross')}L${x(n - 1)} ${y(0)}L${x(0)} ${y(0)}Z" fill="var(--c2)" fill-opacity=".1"/>${LN.map(l => `<path d="${curve(l[0])}" fill="none" stroke="var(--${l[2]})" stroke-width="2.5" stroke-linecap="round"/>${n <= 16 ? days.map((d, i) => `<circle cx="${x(i)}" cy="${y(d[l[0]])}" r="4" fill="var(--${l[2]})" stroke="var(--card)" stroke-width="2"/>`).join('') : ''}`).join('')}
  ${days.map((d, i) => `${i % ev ? '' : `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${br(d.day)}</text>`}<rect class="hit" x="${x(i) - w / 2}" y="${T}" width="${w}" height="${H - T - B}" data-tip="${br(d.day)}\nVendido ${brl(d.gross)}\nAnúncios ${brl(d.adCost)}\nLucro ${brl(d.profit)}"/>`).join('')}</svg>`;
}
const PAY = { pix: ['Pix', 'c1'], credit_card: ['Cartão de crédito', 'c2'], boleto: ['Boleto', 'c3'] };
function donut(list) {
  const g = [['pix'], ['credit_card'], ['boleto'], null].map(k => { const x = list.filter(m => k ? m.name === k[0] : !PAY[m.name]); return { n: k ? PAY[k[0]][0] : 'Outros', c: k ? PAY[k[0]][1] : 'c4', v: x.reduce((a, m) => a + m.items, 0), $: x.reduce((a, m) => a + m.gross, 0) }; }).filter(x => x.v);
  const tot = g.reduce((a, x) => a + x.v, 0), R0 = 74, C = 2 * Math.PI * R0; if (!tot) return EMPTY;
  let o = 0; return `<div class="donut"><svg viewBox="0 0 200 200" role="img" aria-label="Vendas por forma de pagamento">${g.map(x => { const l = x.v / tot * C, e = g.length > 1 ? 3 : 0, q = `<circle cx="100" cy="100" r="${R0}" fill="none" stroke="var(--${x.c})" stroke-width="25" stroke-dasharray="${Math.max(1, l - e)} ${C}" stroke-dashoffset="${-o}" transform="rotate(-90 100 100)" data-tip="${x.n}\n${x.v} itens\n${brl(x.$)}"/>`; o += l; return q; }).join('')}<text x="100" y="99" text-anchor="middle" class="dn">${tot}</text><text x="100" y="119" text-anchor="middle" class="dl">itens pagos</text></svg><ul>${g.map(x => `<li><i style="background:var(--${x.c})"></i>${x.n}<b>${pct(x.v / tot)}</b></li>`).join('')}</ul></div>`;
}
const sw = r => r.id === 'none' || r.status === 'UNKNOWN' ? '<i></i>' : `<button class="sw" role="switch" aria-checked="${r.status === 'ACTIVE'}" aria-label="${r.status === 'ACTIVE' ? 'Pausar' : 'Ativar'} ${esc(r.name)}" data-set="${r.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'}" data-id="${esc(r.id)}"></button>`;
const split = (list, title, names = {}) => { const s = list.reduce((a, x) => a + x.gross, 0) || 1;
  return `<section class="card s4"><div class="head"><h2>${title}</h2></div><div class="split">${list.slice(0, 5).map(x => `<div><span>${esc(names[x.name] || x.name || 'Não informado')}</span><b>${brl(x.gross)}</b><i style="--w:${x.gross / s * 100}%"></i></div>`).join('') || EMPTY}</div></section>`; };

const row = (n, v, w, sub) => `<div><span>${n}</span><b>${v}</b><i style="--w:${Math.min(100, w)}%"></i>${sub ? `<small>${sub}</small>` : ''}</div>`;
function funnel(t, pend) {
  const int = v => v.toLocaleString('pt-BR'), c = t.clicks, made = t.sales + pend.count, of = v => c ? v / c * 100 : 0;
  return `<section class="card s4"><div class="head"><h2>Do clique à venda</h2></div>${c ? `<div class="split">${row('Cliques no link', int(c), 100, `${brl(t.adCost / c)} por clique`)}${row('Pedidos gerados', int(made), of(made), `${num(of(made))}% dos cliques`)}${row('Vendas pagas', int(t.sales), of(t.sales), `${num(of(t.sales))}% dos cliques`)}</div>` : EMPTY}</section>`;
}
function quality(q, warn) {
  const n = q.items, ok = n - q.unattributed, ex = n - q.estimated;
  return `<section class="card s4"><div class="head"><h2>Qualidade dos dados</h2></div>${n ? `<div class="split">${row('Com campanha identificada', pct(ok / n), ok / n * 100, `${ok} de ${n} itens`)}${row('Com comissão exata', pct(ex / n), ex / n * 100, `${ex} de ${n} itens`)}</div>` : EMPTY}${q.foreign ? `<p class="note" style="margin-top:14px">${warn.find(w => w.includes('moeda'))}</p>` : ''}</section>`;
}

async function result() {
  const [a, b] = range(), r = await api(`report?from=${a}&to=${b}`), t = r.total, q = r.quality, p = r.previous;
  const has = !!(t.items || t.spend || t.expenses || t.clicks || t.impressions || t.refunds || t.dispute || r.pending.count || r.rows.length);
  const losing = r.rows.filter(x => x.id !== 'none' && x.profit < 0), lost = losing.reduce((s, x) => s + x.profit, 0), dif = t.profit - p.profit;
  const warn = [q.unattributed && `${q.unattributed} de ${q.items} vendas chegaram sem campanha. Elas contam no total, mas não em uma campanha específica.`,
    q.foreign && `${q.foreign} venda(s) em outra moeda ficaram fora da conta, por falta de cotação para converter em real.`, q.estimated && `${q.estimated} venda(s) vieram sem a sua comissão. O líquido delas foi estimado.`].filter(Boolean);
  R = r; const own = r.rows.filter(x => x.id !== 'none'), money = v => has ? `${v < 0 ? '<span class="min">-</span>' : ''}<small>R$</small>${num(Math.abs(v) / 100)}` : '—', showBrl = v => has ? brl(v) : '—', showNum = v => has ? v : '—';
  // Em um único dia não há curva: o painel mostra os 7 dias que terminam nele.
  const week = a === b ? (await api(`report?from=${add(b, -6)}&to=${b}`)).days : r.days;
  const D = r.days, vs = (a, z) => !has ? '' : z ? `${a >= z ? 'Subiu' : 'Caiu'} ${num(Math.abs(a / z - 1) * 100, 0)}% no período` : 'Sem período anterior para comparar';
  shell(`<div class="top"><section class="card hero ${t.profit < 0 ? 'neg' : ''}"><p class="lead">${t.profit < 0 ? 'Prejuízo' : 'Lucro'} ${PTXT[S.period]}${p.gross || p.spend ? `<span class="delta">${brl(Math.abs(dif))} ${dif < 0 ? 'pior' : 'melhor'} que antes</span>` : ''}</p>
  <div class="big" style="--n:${has ? brl(t.profit).length : 1}">${money(t.profit)}</div>
  <dl class="eq">${[['Você recebeu', t.net - t.revTax - t.refundCost], ['Anúncios com imposto', -t.adCost], ['Despesas', -t.expenses], [t.roi < 0 ? 'Perda por R$ 100' : 'Sobra por R$ 100', t.roi == null ? null : Math.abs(t.roi) * 10000]].map(([k, v]) => `<div><dt>${k}</dt><dd>${!has || v == null ? '—' : brl(v || 0)}</dd></div>`).join('')}</dl>${trail(week, has)}</section>
  ${kpi('cash', 'Faturamento', showBrl(t.gross), vs(t.gross, p.gross), has ? spark(D, 'gross', 'var(--c2)') : '')}${kpi('ads', 'Custo com anúncios', showBrl(t.adCost), has ? `${brl(t.spend)} de mídia + ${brl(t.adTax)} de imposto estimado` : '', has ? spark(D, 'adCost', 'var(--c3)') : '')}
  ${kpi('target', 'ROAS', has ? num(t.roas) : '—', has ? (t.breakeven ? `Empata em ${num(t.breakeven)}` : 'Sem vendas para comparar') : '', has ? meter(t) : '')}${kpi('roi', 'ROI', has ? pct(t.roi) : '—', has ? 'Já com impostos e despesas' : '', has ? spark(D, 'profit', `var(--${t.profit < 0 ? 'loss' : 'gain'})`) : '', !has || t.roi == null ? '' : cls(t.roi))}</div>
  <div class="four">${kpi('cart', 'Vendas aprovadas', showNum(t.sales), has ? `${t.items - t.sales} itens adicionais` : '')}${kpi('tag', 'Custo por venda', has && t.cpa != null ? brl(t.cpa) : '—', has && t.ticket ? `Ticket médio de ${brl(t.ticket)}` : '')}${kpi('pct', 'Margem', has ? pct(t.margin) : '—', has ? 'Lucro sobre o faturamento' : '', '', !has || t.margin == null ? '' : cls(t.margin))}${kpi('clock', 'Vendas pendentes', showBrl(r.pending.amount), has ? `${r.pending.count} pedidos aguardando pagamento` : '')}</div>
  <div class="grid"><section class="card s8"><div class="head"><h2>${a === b ? 'Desempenho em 7 dias' : 'Desempenho por dia'}</h2><div class="leg">${LN.map(l => `<span><i style="background:var(--${l[2]})"></i>${l[1]}</span>`).join('')}</div></div>${lines(week, has)}</section><section class="card s4"><div class="head"><h2>Vendas por pagamento</h2></div>${donut(r.methods)}</section></div>
  <div class="grid"><section class="card s7"><div class="head"><h2>Do vendido ao lucro</h2></div>${cascade(t, has)}</section>
  <section class="card s5"><div class="head"><h2>${losing.length ? `${losing.length} no prejuízo, somando ${brl(-lost)}` : 'Campanhas'}</h2><button class="btn" data-tab="camps">Ver todas</button></div><div class="rank">${own.slice(0, 6).map(x => `<div>${sw(x)}<span class="nm" title="${esc(x.name)}">${esc(x.name)}<br><small>ROI ${pct(x.roi)}</small></span><b class="${cls(x.profit)}">${brl(x.profit)}</b></div>`).join('') || EMPTY}</div></section></div>
  <div class="grid">${split(r.products, 'Vendas por produto')}${funnel(t, r.pending)}${quality(q, warn)}</div>`, 'result');
}

let R;
async function camps() { const [a, b] = range(); R = await api(`report?from=${a}&to=${b}&level=${S.level}`); drawCamps(); }
const COL = [['name', 'Nome'], ['profit', 'Lucro'], ['roi', 'ROI'], ['roas', 'ROAS'], ['breakeven', 'Empata em'], ['adCost', 'Gasto total'], ['gross', 'Vendido'], ['sales', 'Vendas'], ['cpa', 'Custo por venda']];
function rowsHtml() {
  const list = R.rows.filter(r => (r.name + ' ' + (r.parent || '')).toLowerCase().includes(S.q.toLowerCase())).sort((a, b) => {
    const x = a[S.sort], y = b[S.sort]; if (x == null || y == null) return (x == null) - (y == null); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * S.dir; });
  const max = Math.max(1, ...R.rows.map(r => Math.abs(r.profit)));
  return list.map(r => { const w = Math.abs(r.profit) / max * 50, on = r.status === 'ACTIVE', real = r.id !== 'none' && r.status !== 'UNKNOWN';
    return `<tr><td><div class="who">${sw(r)}<div><div class="n">${esc(r.name)}</div><small>${[r.parent && esc(r.parent), real && (r.effective_status === 'ACTIVE' ? 'Ativa' : on ? 'Ativa, sem veicular' : 'Pausada')].filter(Boolean).join(', ')}</small></div></div></td>
    <td class="p" data-l="Lucro"><span class="div"><i style="${r.profit < 0 ? 'right' : 'left'}:50%;width:${w}%;background:var(--${r.profit < 0 ? 'loss' : 'gain'})"></i></span><b class="${cls(r.profit)}">${brl(r.profit)}</b></td>
    <td data-l="ROI">${pct(r.roi)}</td><td data-l="ROAS">${num(r.roas)}</td><td data-l="Empata em">${num(r.breakeven)}</td><td data-l="Gasto">${brl(r.adCost)}</td><td data-l="Vendido">${brl(r.gross)}</td><td data-l="Vendas">${r.sales}</td><td data-l="Custo por venda">${r.cpa == null ? '–' : brl(r.cpa)}</td></tr>`; }).join('') || '<tr><td colspan="9" class="note">Nada encontrado neste período.</td></tr>';
}
function drawCamps() {
  shell(`<section class="card"><div class="head"><div class="seg" style="background:var(--bg)" role="group" aria-label="Nível">${Object.entries(LV).map(([k, v]) => `<button data-lv="${k}" aria-pressed="${S.level === k}">${v}</button>`).join('')}</div><div class="bar"><input id="q" type="search" placeholder="Buscar por nome" aria-label="Buscar por nome" value="${esc(S.q)}"></div></div>
  <div class="scroll"><table class="camps"><thead><tr>${COL.map(([k, v]) => `<th ${S.sort === k ? `aria-sort="${S.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button data-sort="${k}">${v}${S.sort === k ? (S.dir > 0 ? ' ↑' : ' ↓') : ''}</button></th>`).join('')}</tr></thead><tbody>${rowsHtml()}</tbody></table></div></section>
  <p class="note">Gasto total é o gasto na Meta mais o imposto. O lucro por campanha desconta taxas da Cakto, impostos e anúncios. As despesas gerais só entram no resultado total.</p>`, 'camps');
}

const METRIC = { profit: ['Lucro menor que', 'R$'], roi: ['ROI menor que', '%'], sales: ['Vendas abaixo de', ''] };
async function rulesView() {
  const [rs, log] = await Promise.all([api('rules'), api('actions')]);
  shell(`<section class="card"><div class="head"><h2>Regras</h2><span class="note">Conferidas a cada atualização da Meta, cerca de 15 em 15 minutos</span></div>
  ${rs.map(r => `<div class="item"><div><h3>${esc(r.name)}</h3><span class="note">${LV[r.level]}: ${METRIC[r.metric][0].toLowerCase()} ${r.metric === 'profit' ? brl(r.threshold * 100) : num(r.threshold, 0) + METRIC[r.metric][1]}, com gasto de pelo menos ${brl(r.min_spend)}, ${r.days === 1 ? 'hoje' : `em ${r.days} dias`}</span></div>
  <div class="bar"><select data-mode="${r.id}" aria-label="O que fazer"><option value="alert" ${r.mode === 'alert' ? 'selected' : ''}>Só avisar</option><option value="pause" ${r.mode === 'pause' ? 'selected' : ''}>Pausar sozinho</option></select><button class="btn" data-toggle="${r.id}" data-on="${r.enabled}">${r.enabled ? 'Desligar' : 'Ligar'}</button><button class="btn" data-delrule="${r.id}">Excluir</button></div></div>`).join('') || '<p class="note">Nenhuma regra ainda. Crie a primeira abaixo.</p>'}</section>
  <section class="card"><div class="head"><h2>Nova regra</h2></div><form id="frule" class="g2"><label>Nome<input name="name" required maxlength="60" placeholder="Prejuízo no dia"></label><label>Aplicar em<select name="level"><option value="campaign">Campanhas</option><option value="adset">Conjuntos</option><option value="ad">Anúncios</option></select></label>
  <label>Quando<select name="metric"><option value="profit">Lucro menor que (R$)</option><option value="roi">ROI menor que (%)</option><option value="sales">Vendas abaixo de</option></select></label><label>Limite<input name="threshold" type="number" step="any" required value="-50"></label><label>Só depois de gastar (R$)<input name="min_spend" type="number" min="1" step="any" required value="100"></label>
  <label>Período<select name="days"><option value="1">Hoje</option><option value="3">3 dias</option><option value="7">7 dias</option></select></label><label>O que fazer<select name="mode"><option value="alert">Só avisar</option><option value="pause">Pausar sozinho</option></select></label><button class="btn pri">Criar regra</button></form>
  <p class="note" style="margin-top:14px">A pausa automática para sozinha e vira aviso quando os dados estão atrasados, quando mais de 20% das vendas estão sem campanha ou depois de 5 pausas no dia.</p></section>
  <section class="card"><div class="head"><h2>Histórico</h2></div>${log.map(l => `<div class="item"><div><h3>${l.ok ? { pause: 'Pausou', activate: 'Ativou', alert: 'Aviso' }[l.action] : 'Falhou'}: ${esc(l.object_name)}</h3><span class="note">${esc(l.error || l.reason)}</span></div><span class="note">${when(l.at)}</span></div>`).join('') || '<p class="note">Pausas, ativações e avisos aparecem aqui.</p>'}</section>`, 'rules');
}
async function costs() {
  const list = await api('expenses');
  shell(`<section class="card"><div class="head"><h2>Despesas</h2><span class="note">Despesa mensal é dividida pelos dias do mês</span></div>${list.map(e => `<div class="item"><div><h3>${esc(e.name)}</h3><span class="note">${e.kind === 'monthly' ? `Todo mês desde ${br(e.start_day)}${e.end_day ? ' até ' + br(e.end_day) : ''}` : 'Uma vez, em ' + br(e.start_day)}</span></div><div class="bar"><b>${brl(e.amount)}</b><button class="btn" data-delcost="${e.id}">Excluir</button></div></div>`).join('') || '<p class="note">Nenhuma despesa. Cadastre ferramentas, equipe e outros custos fora dos anúncios.</p>'}</section>
  <section class="card"><div class="head"><h2>Nova despesa</h2></div><form id="fcost" class="g2"><label>Nome<input name="name" required maxlength="80"></label><label>Valor (R$)<input name="amount" type="number" min="0.01" step="0.01" required></label><label>Repete<select name="kind"><option value="once">Uma vez</option><option value="monthly">Todo mês</option></select></label><label>Data ou início<input name="start_day" type="date" required value="${iso(now())}"></label><label>Fim (opcional)<input name="end_day" type="date"></label><button class="btn pri">Adicionar</button></form></section>`, 'costs');
}
function conn() {
  const c = S.cfg, k = c.calc, ok = (v, t = 'Conectada') => `<span class="connection-state ${v ? 'on' : ''}">${v ? t : 'Desconectada'}</span>`;
  const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
  const logo = (name, on) => `<span class="platform-logo ${name.toLowerCase()} ${on ? 'is-on' : ''}" aria-hidden="true"><img src="/checkout-${name.toLowerCase()}.svg?v=2" alt=""></span>`;
  const support = `<a class="platform-help" href="https://wa.me/5527996936715?text=Preciso%20de%20ajuda" target="_blank" rel="noopener" aria-label="Precisa de ajuda? Entre em contato"><span class="help-tip" aria-hidden="true"><b>Precisa de ajuda?</b>Entre em contato</span>${ic('<path d="M5 13v-2a7 7 0 0 1 14 0v2M5 13H3v5h4v-5H5Zm14 0h2v5h-4v-5h2ZM17 18c0 2-1.5 3-4 3h-2"/>')}</a>`;
  const platform = (name, on, description, body, extra = '') => `<details class="platform-card ${on ? 'connected' : ''}"><summary><span class="platform-main">${logo(name, on)}<span><b>${name}</b><small>${description}</small></span></span><span class="platform-side">${ok(on)}<span class="chev">⌄</span></span></summary><div class="platform-body">${extra}${body}</div></details>`;
  const caktoHelp = `<ol><li>Abra ${link('https://app.cakto.com.br/dashboard/cakto-api', 'Integrações, Cakto API')} e clique em Criar Chave API.</li><li>Marque a leitura de pedidos (orders)${c.local ? '. Para testar, só isso basta.' : ', produtos (products) e leitura e escrita de webhooks.'}</li><li>Copie o Cliente ID e o Cliente Segredo. O segredo aparece uma única vez.</li></ol>`;
  const caktoForm = `<form id="fcakto" class="g2"><label>Cliente ID<input name="client_id" autocomplete="off" value="${esc(c.cakto.client_id)}" required></label><label>Cliente Segredo<input name="client_secret" type="password" autocomplete="off" placeholder="${c.cakto.secret ? 'Cole o novo segredo' : ''}" required></label><button class="btn pri">${c.cakto.secret ? 'Salvar novas credenciais' : 'Conectar Cakto'}</button></form>`;
  const caktoBody = `${c.cakto.secret ? '<p class="connected-note">Tudo certo. As vendas são conferidas automaticamente.</p>' : ''}<div class="stack">${caktoHelp}${caktoForm}</div>
    ${c.local ? '' : `<details class="sub-details"><summary>Receber vendas na hora (opcional)</summary><div class="stack"><p class="note">Sem isto, as vendas entram em até 10 minutos. ${c.cakto.webhook ? `Configurado. Último evento: ${when(c.cakto.last_webhook)}.` : ''}</p><code>${esc(c.webhook_urls.cakto)}</code><div class="bar"><button class="btn" id="hook" ${c.cakto.webhook || !c.public_ok ? 'disabled' : ''}>Criar webhook na Cakto</button></div><form id="fhook" class="g2"><label>Ou cole a chave (secret)<input name="webhook_secret" type="password" autocomplete="off" required></label><button class="btn">Salvar chave</button></form></div></details>`}`;
  const kiwifyBody = `${c.kiwify.api ? '<p class="connected-note">Tudo certo. O histórico e as novas vendas são conferidos automaticamente.</p>' : ''}<ol><li>Abra <b>Apps › API</b> no painel da Kiwify e clique em <b>Criar API Key</b>.</li><li>Libere as permissões de vendas e webhooks.</li><li>Copie Client ID, Client Secret e Account ID para os campos abaixo.</li></ol><form id="fkiwify" class="g2"><label>Client ID<input name="client_id" autocomplete="off" value="${esc(c.kiwify.client_id)}" required></label><label>Client Secret<input name="client_secret" type="password" autocomplete="off" placeholder="${c.kiwify.api ? 'Cole novamente para trocar' : ''}" required></label><label>Account ID<input name="account_id" autocomplete="off" value="${esc(c.kiwify.account_id)}" required></label><button class="btn pri">${c.kiwify.api ? 'Atualizar Kiwify' : 'Conectar Kiwify'}</button></form><p class="note">Ao conectar, o Prumofy importa o histórico e configura o webhook sozinho. Última conferência: ${when(c.kiwify.last)}.</p><details class="sub-details"><summary>Webhook manual (avançado)</summary><div class="stack"><code>${esc(c.webhook_urls.kiwify)}</code><form id="fkiwifyhook" class="g2"><label>Token do webhook<input name="webhook_token" type="password" autocomplete="off" required></label><button class="btn">Salvar token manual</button></form></div></details>`;
  const hotmartBody = `<ol><li>Na Hotmart, abra <b>Ferramentas › Credenciais</b> e crie uma credencial de produção.</li><li>Copie Client ID, Client Secret e Basic. Depois abra <b>Ferramentas › Webhook</b>, entre na aba <b>Autenticação</b> e copie o Hottok.</li><li>Cadastre a URL abaixo no Webhook 2.0 para eventos de compra.</li></ol><code>${esc(c.webhook_urls.hotmart)}</code><form id="fhotmart" class="g2"><label>Client ID<input name="client_id" autocomplete="off" required></label><label>Client Secret<input name="client_secret" type="password" autocomplete="off" required></label><label>Token Basic<input name="basic" type="password" autocomplete="off" required></label><label>Hottok<input name="hottok" type="password" autocomplete="off" required></label><button class="btn pri">${c.hotmart.connected ? 'Atualizar Hotmart' : 'Conectar Hotmart'}</button></form>${c.hotmart.stored?.n ? `<p class="note"><b>${c.hotmart.stored.n}</b> vendas importadas${c.hotmart.stored.first ? `, de ${br(c.hotmart.stored.first)}/${c.hotmart.stored.first.slice(0, 4)} a ${br(c.hotmart.stored.last)}/${c.hotmart.stored.last.slice(0, 4)}` : ''}.</p>` : ''}<p class="note">Ao conectar, as vendas dos últimos 2 anos entram automaticamente. Vendas em dólar viram real pela cotação do dia. Última conferência: ${when(c.hotmart.last)}.</p>`;
  const connected = [c.cakto.secret, c.kiwify.connected, c.hotmart.connected].filter(Boolean).length;
  shell(`<section class="connection-hero"><div><span class="eyebrow">CENTRAL DE INTEGRAÇÕES</span><h2>Conecte onde você vende</h2><p>Use um ou vários checkouts. O Prumofy reúne todas as vendas no mesmo resultado, sem duplicar pedidos.</p></div><span class="connection-count"><b>${connected}</b> de 3 checkouts ativos</span></section>
  <nav class="connection-steps" aria-label="Etapas da configuração"><span class="active"><b>1</b><i>Checkouts</i></span><span class="${connected ? 'active' : ''}"><b>2</b><i>Anúncios</i></span><span class="${connected && c.meta.accounts.length ? 'active' : ''}"><b>3</b><i>Rastreamento</i></span></nav>
  <section class="connection-section"><div class="section-title"><span>1</span><div><h2>Checkouts</h2><p class="note">Abra somente a plataforma que deseja configurar.</p></div></div><div class="platform-grid">
  ${platform('Cakto', c.cakto.secret, 'API e webhook em tempo real', caktoBody)}
  ${platform('Kiwify', c.kiwify.connected, 'API, histórico e webhook automático', kiwifyBody)}
  ${platform('Hotmart', c.hotmart.connected, 'API, histórico e webhook', hotmartBody)}
  </div></section>
  <section class="card stack connection-block"><div class="section-title"><span>2</span><div><h2>Meta Ads</h2><p class="note">Conecte as contas que pagam os anúncios.</p></div></div>${ok(c.meta.token && c.meta.accounts.length, c.meta.accounts.length ? c.meta.accounts.map(a => esc(a.name)).join(', ') : 'Conectada')}
  ${c.meta.oauth ? `<p>Entre com o Facebook e autorize o acesso às suas contas de anúncios. O Prumofy não recebe sua senha.</p><div class="bar"><a class="btn meta-login" href="/auth/meta">${c.meta.token ? 'Reconectar com Facebook' : 'Conectar com Facebook'}</a>${c.meta.token ? '<button class="btn" id="meta-accounts">Escolher contas</button>' : ''}</div><p class="note">Você poderá escolher quais contas usar depois de autorizar.</p>` : '<p class="note">A conexão automática ainda não foi configurada pelo administrador.</p>'}
  <div id="accs"></div><details><summary>Conexão manual (avançado)</summary><div class="stack"><ol><li>Gere um token em um app da Meta com a API de Marketing.</li><li>Adicione ads_read e ads_management.</li><li>Cole o token abaixo.</li></ol><form id="fmeta" class="g2"><label>Token de acesso<input name="token" type="password" autocomplete="off" placeholder="${c.meta.token ? 'Salvo. Preencha só para trocar.' : ''}" ${c.meta.token ? '' : 'required'}></label><button class="btn">${c.meta.token ? 'Trocar token' : 'Usar token manual'}</button></form></div></details></section>
  <section class="card stack connection-block"><div class="section-title"><span>3</span><div><h2>Rastreamento das campanhas</h2><p class="note">Leve as UTMs do anúncio até o checkout.</p></div></div><p class="note">Se os seus anúncios já usam as UTMs da Utmify, não mude nada. Caso contrário, use nos Parâmetros de URL:</p><code>utm_source=FB&amp;utm_campaign={{campaign.id}}&amp;utm_medium={{adset.id}}&amp;utm_content={{ad.id}}&amp;utm_term={{placement}}</code>${c.local ? '' : `<details class="sub-details"><summary>Script para a página de vendas</summary><div class="stack"><p class="note">Cole antes do fechamento da página para encaminhar as UTMs aos links de checkout.</p><code>${esc(c.script)}</code></div></details>`}</section>
  <details class="card calc-card"><summary><span><b>Ajustes do cálculo</b><small>Impostos, reembolsos e moeda</small></span><span class="chev">⌄</span></summary><div class="platform-body"><form id="fcalc" class="g2"><label>Imposto estimado da Meta (%)<input name="ad_tax_pct" inputmode="decimal" value="${esc(k.ad_tax_pct)}" placeholder="Automático: 13,83%" aria-describedby="meta-tax-help"><small class="note" id="meta-tax-help">Deixe em branco para usar a estimativa automática.</small></label><label>Seu imposto sobre vendas (%)<input name="revenue_tax_pct" inputmode="decimal" value="${esc(k.revenue_tax_pct)}"></label><label>Esse imposto incide sobre<select name="revenue_tax_base"><option value="gross">Valor da venda</option><option value="net" ${k.revenue_tax_base === 'net' ? 'selected' : ''}>Valor que você recebe</option></select></label>
  <label>Custo por reembolso (R$)<input name="refund_cost" inputmode="decimal" value="${esc(k.refund_cost)}"></label><label>Cotação do dólar (R$)<input name="usd_brl" inputmode="decimal" value="${esc(k.usd_brl)}" placeholder="Automática: a do dia da venda" aria-describedby="usd-help"><small class="note" id="usd-help">Deixe em branco para usar a cotação do Banco Central de cada dia.</small></label><label>Seu e-mail na Cakto<input name="cakto_email" type="email" value="${esc(k.cakto_email)}" placeholder="Necessário se for coprodutor"></label><button class="btn pri">Salvar ajustes</button></form></div></details>${support}`);
}
const CONTA = window.prumoConta?.({ $, S, api, esc, toast, leave });
const VIEW = { result, camps, rules: rulesView, costs, conn, conta: () => shell(CONTA.view()) };
let seq = 0;
const showMetaAccounts = l => { const on = new Set(S.cfg.meta.accounts.map(a => a.id));
  $('#accs').innerHTML = `<form id="faccs">${l.map(a => `<label style="display:flex;gap:10px;color:var(--ink)"><input type="checkbox" name="${esc(a.id)}" ${on.has(a.id) ? 'checked' : ''}><span>${esc(a.name)}<br><small class="note">${esc(a.currency)}, fuso ${esc(a.timezone)}</small></span></label>`).join('') || '<p class="note">A Meta não liberou nenhuma conta de anúncios para este acesso. Confira se você selecionou o negócio e as contas corretas.</p>'}<div><button class="btn pri">Usar estas contas</button></div></form>`;
};
async function go() { const n = ++seq; try { if (!S.cfg) { S.cfg = await api('config'); if (location.hash === '#conta' && CONTA && S.cfg.account) { S.tab = 'conta'; history.replaceState(null, '', '/app'); } } if (n === seq) await (blank(S.cfg) && DATA.includes(S.tab) ? shell(CONTA.empty()) : VIEW[S.tab]());
    if (n === seq && metaReturn) { const result = metaReturn; metaReturn = null; history.replaceState(null, '', '/app');
      if (result === 'connected') { showMetaAccounts(await api('settings/meta', {})); toast('Facebook conectado. Agora escolha as contas de anúncios.'); }
      else if (result === 'missing-ads-permissions') toast('A Meta não concedeu acesso aos anúncios. O administrador do Prumofy precisa revisar as permissões do app na Meta.');
      else toast(result === 'cancelled' ? 'A conexão com o Facebook foi cancelada.' : result === 'invalid' ? 'A conexão expirou. Tente novamente.' : 'Não foi possível conectar com o Facebook. Tente novamente.'); }
  } catch (e) { toast(e.message); } }
const reload = async () => { S.cfg = await api('config'); await go(); };
// Atualização sozinha: se a aba mudou durante a espera, não redesenha (apagaria o que está sendo digitado).
const poll = async () => { S.cfg = await api('config'); if (DATA.includes(S.tab)) await go(); };

document.addEventListener('click', async e => {
  if (e.target.closest('.platform-help')) { e.stopPropagation(); return; }
  const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  if (d.tab) { S.tab = d.tab; await go(); scrollTo(0, 0); }
  else if (d.per) { if (d.per === 'custom' && S.period !== 'custom') [S.from, S.to] = range(); S.period = d.per; go(); }
  else if (d.lv) { S.level = d.lv; go(); }
  else if (d.sort) { S.dir = S.sort === d.sort ? -S.dir : (d.sort === 'name' || d.sort === 'profit' ? 1 : -1); S.sort = d.sort; drawCamps(); }
  else if (d.set) {
    const r = R.rows.find(x => x.id === d.id), stop = d.set === 'PAUSED';
    if (await ask(`${stop ? 'Pausar' : 'Ativar'} "${r.name}"?`, stop ? 'Os anúncios param de rodar na Meta. Você pode ativar de novo quando quiser.' : 'Os anúncios voltam a rodar e a gastar na Meta.', stop ? 'Pausar' : 'Ativar', stop))
      busy(b, async () => { const x = await api('status', { id: d.id, status: d.set }); r.status = x.status; r.effective_status = x.effective_status; S.tab === 'camps' ? drawCamps() : await go(); toast(stop ? 'Pausada na Meta.' : 'Ativada na Meta.'); });
  }
  else if (d.toggle) busy(b, async () => { await api('rules/update', { id: d.toggle, enabled: d.on !== '1' }); go(); });
  else if (d.delrule) busy(b, async () => { if (await ask('Excluir esta regra?', 'O histórico continua guardado.', 'Excluir', 1)) { await api('rules/update', { id: d.delrule, delete: true }); go(); } });
  else if (d.delcost) busy(b, async () => { if (await ask('Excluir esta despesa?', 'Ela sai do cálculo de todos os períodos.', 'Excluir', 1)) { await api('expenses/delete', { id: d.delcost }); go(); } });
  else if (b.id === 'sync') busy(b, async () => { const label = b.textContent; b.textContent = 'Atualizando…'; try { S.cfg = await api('sync', {}); await go(); } finally { if (b.isConnected) b.textContent = label; } });
  else if (b.id === 'hook') busy(b, async () => { const r = await api('settings/cakto/webhook', {}); toast(`Webhook criado para ${r.products} produto(s).`); await reload(); });
  else if (b.id === 'meta-accounts') busy(b, async () => showMetaAccounts(await api('settings/meta', {})));
  else if (b.id === 'theme') { const n = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; document.documentElement.dataset.theme = n; store('prumo_tema', n); }
});
document.addEventListener('submit', e => {
  const f = e.target; if (!f.id) return; e.preventDefault(); const v = Object.fromEntries(new FormData(f)), b = f.querySelector('button');
  busy(b, async () => {
    if (f.id === 'frule') { await api('rules', v); return go(); }
    if (f.id === 'fcost') { await api('expenses', v); return go(); }
    if (f.id === 'fcalc') { await api('settings/calc', v); toast('Ajustes salvos.'); return reload(); }
    if (f.id === 'fcakto' || f.id === 'fhook') { const r = await api('settings/cakto', v); toast(f.id === 'fhook' ? 'Chave salva.' : `Cakto conectada: ${r.found} pedidos nos últimos 7 dias.`); return reload(); }
    if (f.id === 'fkiwify' || f.id === 'fkiwifyhook') { const r = await api('settings/kiwify', v); toast(f.id === 'fkiwifyhook' ? 'Token do webhook salvo.' : `Kiwify conectada: ${r.found} vendas encontradas nos últimos 7 dias.`); return reload(); }
    if (f.id === 'fhotmart') { const r = await api('settings/hotmart', v); toast(`Hotmart conectada. Credenciais validadas com sucesso.`); return reload(); }
    if (f.id === 'fmeta') { showMetaAccounts(await api('settings/meta', v)); return; }
    if (f.id === 'faccs') { await api('settings/meta/accounts', { ids: Object.keys(v) }); toast('Contas salvas. A primeira busca pode levar alguns minutos.'); S.tab = 'result'; return reload(); }
  });
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'from' || t.id === 'to') { S[t.id] = t.value; if (S.from && S.to && S.from <= S.to) go(); }
  else if (t.dataset.mode) busy(t, async () => {
    if (t.value === 'pause' && !await ask('Deixar esta regra pausar sozinha?', 'Ela vai parar anúncios na Meta sem pedir sua confirmação.', 'Permitir')) { t.value = 'alert'; return; }
    await api('rules/update', { id: t.dataset.mode, mode: t.value }); toast('Regra atualizada.'); });
});
document.addEventListener('input', e => { if (e.target.id === 'q') { S.q = e.target.value; $('.camps tbody').innerHTML = rowsHtml(); } });
document.addEventListener('pointermove', e => { const h = e.target.closest?.('[data-tip]'), t = $('#tip'); t.hidden = !h; if (h) { t.textContent = h.dataset.tip; t.style.left = Math.min(e.clientX + 14, innerWidth - t.offsetWidth - 8) + 'px'; t.style.top = Math.max(8, e.clientY - t.offsetHeight - 12) + 'px'; } });
go();
// Enquanto a primeira busca roda, a tela acompanha de perto.
setInterval(() => { const c = S.cfg; if (!window.PREVIEW && c && (c.meta.running || c.cakto.running || c.kiwify?.running || c.hotmart?.running) && DATA.includes(S.tab) && !$('#dlg').open) poll().catch(() => {}); }, 5000);
setInterval(async () => { if (!window.PREVIEW && S.cfg && !document.hidden && DATA.includes(S.tab) && !$('#dlg').open && document.activeElement?.id !== 'q') { try { await poll(); } catch {} } }, 120000);
})();
