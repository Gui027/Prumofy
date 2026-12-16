/* Leva as UTMs do anúncio até checkouts compatíveis. Cole na página de vendas. */
(function () {
  var K = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'sck'], S = 'prumo_utm';
  var here = new URLSearchParams(location.search), v = {};
  K.forEach(function (k) { if (here.get(k)) v[k] = here.get(k); });
  try {
    // Guarda o último anúncio clicado por 7 dias.
    if (Object.keys(v).length) localStorage.setItem(S, JSON.stringify({ v: v, t: Date.now() }));
    else { var o = JSON.parse(localStorage.getItem(S) || 'null'); if (o && Date.now() - o.t < 6048e5) v = o.v; }
  } catch (e) {}
  if (!Object.keys(v).length) return;
  function fix(a) {
    try {
      var u = new URL(a.href);
      if (!/(^|\.)(cakto\.com\.br|kiwify\.com\.br|hotmart\.com)$/.test(u.hostname)) return;
      K.forEach(function (k) { if (v[k]) u.searchParams.set(k, v[k]); });
      // A Hotmart também devolve o identificador de origem nos campos src/sck.
      if (/(^|\.)hotmart\.com$/.test(u.hostname)) {
        if (v.utm_campaign && !u.searchParams.get('src')) u.searchParams.set('src', v.utm_campaign);
        if (v.sck) u.searchParams.set('sck', v.sck);
      }
      a.href = u.toString();
    } catch (e) {}
  }
  function all() { document.querySelectorAll('a[href]').forEach(fix); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', all); else all();
  // Botões criados depois (pop-ups, construtores de página) são corrigidos no clique.
  ['pointerdown', 'click'].forEach(function (t) {
    document.addEventListener(t, function (e) { var a = e.target.closest && e.target.closest('a[href]'); if (a) fix(a); }, true);
  });
})();
