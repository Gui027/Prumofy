// Carrega no <head>, sem defer: o tema entra antes da primeira pintura.
(() => {
  const raiz = document.documentElement;
  const ler = () => { try { return localStorage.getItem('prumo_tema'); } catch { return null; } };
  const pintar = t => {
    raiz.dataset.theme = t;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'light' ? '#f4f1f8' : '#09070d');
  };
  pintar(ler() === 'light' ? 'light' : 'dark');

  document.addEventListener('DOMContentLoaded', () => {
    const $ = (s, f) => document.querySelectorAll(s).forEach(f);

    // Tema
    const botao = document.getElementById('tema');
    const rotulo = () => { botao.textContent = raiz.dataset.theme === 'light' ? 'Usar tema escuro' : 'Usar tema claro'; };
    rotulo(); botao.hidden = false;
    botao.addEventListener('click', () => {
      pintar(raiz.dataset.theme === 'light' ? 'dark' : 'light'); rotulo();
      try { localStorage.setItem('prumo_tema', raiz.dataset.theme); } catch { /* sem armazenamento: vale só nesta página */ }
    });

    // Menu: é um <details>, então abre mesmo sem este arquivo
    const menu = document.querySelector('.menu'), abre = menu.querySelector('summary');
    menu.addEventListener('toggle', () => abre.setAttribute('aria-label', menu.open ? 'Fechar menu' : 'Abrir menu'));
    menu.addEventListener('click', e => { if (e.target.closest('a')) menu.open = false; });
    document.addEventListener('click', e => { if (!menu.contains(e.target)) menu.open = false; });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.open) { menu.open = false; abre.focus(); } });

    // Barras das campanhas crescem a partir do fio, uma vez
    const tabela = document.querySelector('.camp table');
    if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      tabela.classList.add('anima');
      const olho = new IntersectionObserver(v => {
        if (!v.some(x => x.isIntersecting)) return;
        olho.disconnect(); tabela.classList.add('vai');
      }, { threshold: .25 });
      olho.observe(tabela);
    }

    // Cadastro fechado: "Criar conta" vira "Entrar". Se a consulta falhar, fica como está.
    fetch('/api/public').then(r => r.ok ? r.json() : null).then(c => {
      if (!c || c.signup_open !== false) return;
      $('[data-criar=some],[data-aberto]', e => { e.hidden = true; });
      $('[data-criar=troca]', e => { e.textContent = 'Entrar'; e.href = '/entrar'; });
      $('[data-entrar]', e => e.classList.remove('t'));
      $('[data-fechado]', e => { e.hidden = false; });
    }).catch(() => {});
  });
})();
