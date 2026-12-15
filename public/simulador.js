// Simulador da landing: do vendido ao lucro, no próprio navegador. Nada é enviado nem guardado.
// Script clássico (defer). No Node, só expõe as funções puras para test/simulador.test.js.
(() => {
  const META = 13.83; // padrão de ad_tax_pct no painel
  const MAX = 9999999999; // R$ 99.999.999,99 em centavos
  const INICIO = { vendido: 1000000, anuncios: 500000, taxas: 41, imposto: 6 };

  // Mesma conta e mesmos arredondamentos de finish(), em lib/metrics.js. Dinheiro em centavos inteiros.
  function calcular({ vendido, anuncios, taxas, imposto, meta = META }) {
    const platform = Math.round(vendido * (taxas / 100)), net = vendido - platform;
    const revTax = Math.round(vendido * (imposto / 100));
    const adTax = Math.round(anuncios * (meta / 100)), adCost = anuncios + adTax;
    const profit = net - revTax - adCost, kept = net - revTax;
    return {
      gross: vendido, spend: anuncios, platform, net, revTax, adTax, adCost, profit,
      roi: adCost ? profit / adCost : null,
      roas: anuncios ? vendido / anuncios : null,
      breakeven: vendido && kept > 0 ? (1 + meta / 100) * vendido / kept : null,
    };
  }

  // Aceita "R$ 10.000,00", "10000", "10.000", "10,5", "10.5" e "1,234.56". Vazio vale zero; null é inválido.
  function ler(texto) {
    let s = String(texto).replace(/R\$|%|\s/gi, '');
    if (!/^[\d.,]*$/.test(s)) return null;
    if (!/\d/.test(s)) return 0;
    const v = s.lastIndexOf(','), p = s.lastIndexOf('.');
    return { s, v, p };
  }
  const juntar = (s, i) => Number((i < 0 ? s : s.slice(0, i)).replace(/[.,]/g, '') + '.' + (i < 0 ? '' : s.slice(i + 1)) + '0');
  function lerDinheiro(texto) {
    const t = ler(texto);
    if (!t) return t;
    const { s, v, p } = t;
    let i = -1;
    if (v > p) i = s.indexOf(',') === v ? v : -1;
    // Ponto só separa centavos com 1 ou 2 algarismos depois; senão é milhar, como em "10.000".
    else if (p >= 0 && s.length - p <= 3) i = p;
    const c = Math.round(juntar(s, i) * 100);
    return c <= MAX ? c : null;
  }
  function lerPercentual(texto) {
    const t = ler(texto);
    if (!t) return t;
    if ((t.s.match(/[.,]/g) || []).length > 1) return null;
    const n = Math.round(juntar(t.s, Math.max(t.v, t.p)) * 100) / 100;
    return n <= 100 ? n : null;
  }

  const num = (v, min = 2, max = min) => (Math.round(v * 10 ** max) / 10 ** max + 0)
    .toLocaleString('pt-BR', { minimumFractionDigits: min, maximumFractionDigits: max });
  const brl = c => (c < 0 ? '-' : '') + 'R$\u00a0' + num(Math.abs(c) / 100);
  const indice = v => v === null ? '–' : num(v);
  const porcento = v => v === null ? '–' : num(v * 100, 1) + '%';

  const veredito = p => p < 0 ? 'Prejuízo da campanha' : p > 0 ? 'Lucro da campanha' : 'Resultado da campanha';
  function leitura(r) {
    if (!r.gross && !r.spend) return 'Informe quanto vendeu e quanto gastou para ver o resultado.';
    if (!r.gross) return 'Sem vendas, todo o custo dos anúncios vira prejuízo.';
    if (!r.spend) return 'Sem gasto em anúncios, não há ROAS nem ROI para calcular.';
    if (r.breakeven === null) return 'Com esses custos, nenhum ROAS empata: taxas e imposto levam tudo o que entra.';
    const e = indice(r.breakeven);
    if (r.profit < 0) return `Com esses custos, a campanha só empata com ROAS de ${e}.`;
    if (r.profit > 0) return `Com esses custos, a campanha empata com ROAS de ${e}. Acima disso, dá lucro.`;
    return 'A campanha empatou: não deu lucro nem prejuízo.';
  }
  function resumo(r) {
    const p = r.profit, partes = [p < 0 ? `Prejuízo de ${brl(-p)}.` : p > 0 ? `Lucro de ${brl(p)}.` : 'Resultado: zero.'];
    if (r.roas !== null) partes.push(`ROAS ${indice(r.roas)}.`);
    if (r.breakeven !== null) partes.push(`Empata em ${indice(r.breakeven)}.`);
    if (r.roi !== null) partes.push(`ROI ${porcento(r.roi)}.`);
    return partes.join(' ');
  }

  if (typeof document === 'undefined') {
    globalThis.PrumoSimulador = { META, MAX, INICIO, calcular, lerDinheiro, lerPercentual, brl, indice, porcento, leitura, resumo };
    return;
  }

  const campo = (id, tipo, sinal = '') => `<dd class="sim-campo sim-${tipo}"><span class="sim-caixa">
    ${tipo === 'reais' ? `<span class="sim-un" aria-hidden="true">${sinal}R$</span>` : ''}
    <input id="sim-${id}" name="${id}" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" maxlength="24" aria-describedby="sim-${id}-d">
    ${tipo === 'pct' ? '<span class="sim-un" aria-hidden="true">%</span>' : ''}</span></dd>`;
  const linha = (id, rotulo, unidade, nota, tipo, sinal) => `<div class="sim-linha">
    <dt><label for="sim-${id}">${rotulo}<span class="sim-vh">, ${unidade}</span></label><span class="sim-nota" id="sim-${id}-d">${nota}</span></dt>
    ${campo(id, tipo, sinal)}${tipo === 'pct' ? `<dd class="sim-valor" data-v="${id}"></dd>` : ''}
    <dd class="sim-erro" id="sim-${id}-e" hidden></dd></div>`;

  const MOLDE = `<div class="sim" role="group" aria-label="Simulador de lucro" tabindex="-1">
    <p class="sim-aviso"><strong>Simulação.</strong> <span data-v="aviso"></span></p>
    <div class="sim-grade">
      <div class="sim-extrato"><dl>
        ${linha('vendido', 'Vendido', 'em reais', 'Vendas aprovadas', 'reais')}
        ${linha('taxas', 'Taxas e coprodutor', 'porcentagem do vendido', 'Parte do vendido que não fica com você', 'pct')}
        ${linha('imposto', 'Seu imposto', 'porcentagem do vendido', 'Sobre o valor das vendas', 'pct')}
        ${linha('anuncios', 'Anúncios na Meta', 'em reais', 'Gasto com a campanha', 'reais', '-')}
        <div class="sim-linha"><dt>Imposto da Meta<span class="sim-nota">${num(META)}% sobre o gasto</span></dt><dd class="sim-valor" data-v="meta"></dd></div>
        <div class="sim-linha sim-total"><dt data-v="veredito"></dt><dd data-v="lucro"></dd></div>
      </dl></div>
      <div class="sim-lado">
        <dl class="sim-ind">
          <div><dt>ROAS</dt><dd data-v="roas"></dd></div>
          <div><dt>Empata em</dt><dd data-v="empate"></dd></div>
          <div><dt>ROI</dt><dd data-v="roi"></dd></div>
        </dl>
        <div class="sim-medidor" aria-hidden="true"><i></i><b></b></div>
        <p class="sim-leitura" data-v="leitura"></p>
        <button class="sim-voltar" type="button" hidden>Restaurar valores</button>
      </div>
    </div>
    <p class="sim-rodape">Sem reembolsos nem despesas gerais. O que você digita não é enviado nem guardado.</p>
    <p class="sim-vh" data-v="vivo" aria-live="polite" aria-atomic="true"></p>
  </div>`;

  function montar() {
    const alvo = document.getElementById('simulador');
    if (!alvo) return;
    alvo.innerHTML = MOLDE;
    const raiz = alvo.firstElementChild, valores = { ...INICIO };
    const v = {}, entradas = [...raiz.querySelectorAll('input')];
    for (const e of raiz.querySelectorAll('[data-v]')) v[e.dataset.v] = e;
    const medidor = raiz.querySelector('.sim-medidor'), voltar = raiz.querySelector('.sim-voltar');
    const reais = e => e.name === 'vendido' || e.name === 'anuncios';
    const texto = e => reais(e) ? num(valores[e.name] / 100) : num(valores[e.name], 0, 2);
    let espera;

    // Leitor de tela: um único anúncio, depois que a pessoa para de digitar.
    const anunciar = (t, ms = 900) => { clearTimeout(espera); espera = setTimeout(() => { v.vivo.textContent = t; }, ms); };
    const menos = c => c ? brl(-c) : brl(0);

    function desenhar() {
      const r = calcular(valores), inicial = Object.keys(INICIO).every(k => valores[k] === INICIO[k]);
      v.taxas.textContent = menos(r.platform);
      v.imposto.textContent = menos(r.revTax);
      v.meta.textContent = menos(r.adTax);
      v.veredito.textContent = veredito(r.profit);
      v.lucro.textContent = brl(r.profit);
      v.roas.textContent = indice(r.roas);
      v.empate.textContent = indice(r.breakeven);
      v.roi.textContent = porcento(r.roi);
      v.leitura.textContent = leitura(r);
      v.aviso.textContent = inicial ? 'Preencha com os seus valores.' : 'Resultado com os números que você digitou.';
      raiz.dataset.sinal = Math.sign(r.profit);
      voltar.hidden = inicial;
      // Mesma ideia do medidor do painel: a barra é o ROAS; a marca, o ponto de empate.
      const teto = 1.2 * Math.max(r.roas || 0, r.breakeven || 0);
      medidor.classList.toggle('sim-vazio', r.roas === null || r.breakeven === null);
      medidor.style.setProperty('--r', teto ? (r.roas || 0) / teto : 0);
      medidor.style.setProperty('--e', teto ? (r.breakeven || 0) / teto : 0);
      return r;
    }
    function erro(e, msg) {
      const p = document.getElementById(e.id + '-e');
      p.hidden = !msg; p.textContent = msg || '';
      if (msg) e.setAttribute('aria-invalid', 'true'); else e.removeAttribute('aria-invalid');
      e.setAttribute('aria-describedby', `${e.id}-d${msg ? ` ${e.id}-e` : ''}`);
    }
    const lerCampo = e => (reais(e) ? lerDinheiro : lerPercentual)(e.value);
    const preencher = () => { for (const e of entradas) { e.value = texto(e); erro(e); } };

    function concluir(e) {
      if (lerCampo(e) !== null) { e.value = texto(e); return; }
      const msg = (reais(e) ? 'Use um valor de 0 a 99.999.999,99.' : 'Use um número de 0 a 100.') + ' A conta segue com ' + (reais(e) ? brl(valores[e.name]) : texto(e) + '%') + '.';
      erro(e, msg);
      anunciar(msg, 150);
    }
    for (const e of entradas) {
      e.addEventListener('input', () => {
        const n = lerCampo(e);
        if (n === null) { clearTimeout(espera); return; } // valor incompleto: avisa ao sair do campo
        erro(e);
        if (n === valores[e.name]) return;
        valores[e.name] = n;
        anunciar(resumo(desenhar()));
      });
      e.addEventListener('blur', () => concluir(e));
      e.addEventListener('keydown', k => { if (k.key === 'Enter' && !k.isComposing) concluir(e); });
    }
    voltar.addEventListener('click', () => {
      Object.assign(valores, INICIO);
      preencher();
      raiz.focus({ preventScroll: true }); // o botão some: o foco não pode se perder
      anunciar('Valores restaurados. ' + resumo(desenhar()), 150);
    });
    preencher();
    desenhar();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', montar); else montar();
})();
