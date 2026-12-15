// Telas de conta: /entrar, /criar-conta, /recuperar-senha e /redefinir-senha. A rota escolhe o <template>.
(() => {
  const raiz = document.documentElement;
  let tema = null;
  try { tema = localStorage.getItem('prumo_tema'); } catch { /* armazenamento bloqueado */ }
  raiz.dataset.theme = tema === 'light' ? 'light' : 'dark';

  const rota = location.pathname.replace(/\/+$/, '');

  // O token vem no fragmento (#token=), fica só nesta variável e sai da URL antes de qualquer pedido.
  let token = '';
  const lerToken = () => {
    const t = rota === '/redefinir-senha' && new URLSearchParams(location.hash.slice(1)).get('token') || '';
    if (location.hash) history.replaceState(null, '', location.pathname);
    return t;
  };
  token = lerToken();

  // Avisos de outras telas chegam por código; texto da URL nunca vai para a página.
  const AVISOS = { 'senha-alterada': 'Senha alterada. Entre com a senha nova.', sessao: 'Sua sessão terminou. Entre de novo para continuar.', 'conta-excluida': 'Sua conta foi excluída.' };
  const codigo = new URLSearchParams(location.search).get('aviso');
  const aviso = rota === '/entrar' && Object.hasOwn(AVISOS, codigo || '') ? AVISOS[codigo] : '';
  if (location.search) history.replaceState(null, '', location.pathname);

  const REDE = 'Não foi possível conectar. Confira sua internet e tente de novo.';
  const FALHA = 'Algo deu errado do nosso lado. Tente de novo em alguns minutos.';
  const LIMITE = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
  const ENVIANDO = { login: 'Entrando…', signup: 'Criando conta…', 'password/forgot': 'Enviando…', 'password/reset': 'Salvando…' };
  const FIO = '<svg viewBox="0 0 12.8 21.7"><path d="M6.4 0L0 7.1L6.4 21.7L12.8 7.1Z"/></svg>';

  // Devolve { status, dados }; status 0 = sem rede ou tempo esgotado.
  const pedir = async (caminho, corpo, ms = 30000) => {
    const corta = new AbortController(), t = setTimeout(() => corta.abort(), ms);
    try {
      const r = await fetch('/api/' + caminho, { signal: corta.signal, cache: 'no-store', credentials: 'same-origin',
        ...(corpo && { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Prumo': '1' }, body: JSON.stringify(corpo) }) });
      const texto = await r.text();
      let dados = null;
      try { dados = JSON.parse(texto); } catch { /* resposta que não é JSON */ }
      return { status: r.ok && !dados ? 500 : r.status, dados };
    } catch { return { status: 0, dados: null }; } finally { clearTimeout(t); }
  };

  let publico = null; // null = sem resposta: mantém tudo à mostra, e o envio trata o caso
  const buscaPublico = pedir('public', null, 10000).then(r => { if (r.status === 200) publico = r.dados; });

  let tela, status, enviando = false, primeira = true, emailDigitado = '';
  const $ = s => tela.querySelector(s);
  const campo = nome => tela.querySelector(`[name="${nome}"]`);

  // ---------- telas ----------
  const telaInicial = () => {
    if (rota === '/criar-conta') return publico?.signup_open === false ? 'v-fechado' : 'v-criar';
    if (rota === '/recuperar-senha') return publico?.reset_available === false ? 'v-indisponivel' : 'v-recuperar';
    if (rota === '/redefinir-senha') return token ? 'v-redefinir' : 'v-invalido';
    return 'v-entrar';
  };
  const condicionais = () => {
    const some = { signup: publico?.signup_open === false, reset: publico?.reset_available === false };
    tela.querySelectorAll('[data-se]').forEach(e => { e.hidden = some[e.dataset.se]; });
  };
  const mostrar = id => {
    const modelo = document.getElementById(id);
    tela.replaceChildren(modelo.content.cloneNode(true));
    document.title = modelo.dataset.titulo + ' | Prumofy';
    const h1 = $('h1'), fio = document.createElement('span');
    fio.className = 'hang' + (primeira ? ' entra' : ''); fio.setAttribute('aria-hidden', 'true'); fio.innerHTML = FIO;
    h1.append(fio);
    condicionais();
    if (primeira && aviso && $('.aviso')) {
      const a = $('.aviso'); a.hidden = false;
      setTimeout(() => { a.textContent = aviso; }, 50); // muda depois de visível, para o leitor de tela anunciar
    }
    if (primeira) { if (matchMedia('(min-width:1024px)').matches) $('form input')?.focus(); }
    else { h1.tabIndex = -1; h1.focus(); scrollTo(0, 0); }
    if (id === 'v-recuperar' && emailDigitado) campo('email').value = emailDigitado;
    primeira = false;
  };

  // ---------- erros ----------
  const erroCampo = (nome, texto) => {
    const c = campo(nome);
    document.getElementById(nome + '-erro').textContent = texto;
    if (texto) c.setAttribute('aria-invalid', 'true'); else c.removeAttribute('aria-invalid');
  };
  const balancar = () => {
    const fio = $('.hang');
    fio.classList.remove('entra', 'erro-fio'); void fio.offsetWidth; fio.classList.add('erro-fio');
  };
  const erroGeral = partes => { // texto ou lista de textos e [texto, rota]
    const f = $('.faixa');
    f.hidden = false;
    f.replaceChildren(...[].concat(partes).map(p => {
      if (typeof p === 'string') return p;
      const a = document.createElement('a'); a.textContent = p.texto; a.href = p.href; return a;
    }));
    f.focus(); balancar();
  };
  const errosDe = api => {
    const e = {}, v = n => campo(n)?.value ?? '', tam = s => [...s].length;
    if (campo('name')) { const n = v('name').trim(); if (!n) e.name = 'Informe seu nome.'; else if (tam(n) > 80) e.name = 'O nome pode ter até 80 caracteres.'; }
    if (campo('email')) {
      const m = v('email').trim();
      if (!m) e.email = api === 'login' ? 'Informe seu e-mail ou usuário.' : 'Informe seu e-mail.';
      else if (api !== 'login' && (m.length > 254 || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(m))) e.email = 'Confira o e-mail. Ele deve ter este formato: nome@exemplo.com.';
    }
    if (campo('password')) {
      const n = tam(v('password'));
      if (!n) e.password = 'Informe sua senha.';
      else if (api !== 'login' && n < 10) e.password = 'A senha precisa ter pelo menos 10 caracteres.';
      else if (api !== 'login' && n > 200) e.password = 'A senha pode ter até 200 caracteres.';
    }
    if (campo('accept') && !campo('accept').checked) e.accept = 'Para criar a conta, aceite os Termos e a Política de privacidade.';
    return e;
  };

  // ---------- envio ----------
  let espera;
  const ocupado = (form, sim) => {
    const b = form.querySelector('.b'), rotulo = b.querySelector('span'), api = form.dataset.api;
    enviando = sim; clearTimeout(espera);
    if (sim) {
      b.setAttribute('aria-busy', 'true'); b.setAttribute('aria-disabled', 'true');
      b.dataset.rotulo = rotulo.textContent;
      espera = setTimeout(() => { b.classList.add('carrega'); rotulo.textContent = status.textContent = ENVIANDO[api]; }, 200);
    } else {
      b.removeAttribute('aria-busy'); b.removeAttribute('aria-disabled'); b.classList.remove('carrega');
      if (b.dataset.rotulo) rotulo.textContent = b.dataset.rotulo;
      status.textContent = '';
    }
  };

  const CASAS = ['/app', '/admin'];
  const sucesso = (api, dados) => {
    // Destinos fixos: nada da URL decide para onde ir. O botão segue ocupado até a página trocar.
    if (api === 'login') return location.replace(dados.admin === true ? '/admin' : '/app');
    if (api === 'signup') return location.replace('/app');
    if (api === 'password/reset') { token = ''; return location.replace('/entrar?aviso=senha-alterada'); }
    enviando = false; status.textContent = ''; mostrar('v-enviado');
  };
  const recusa = (api, { status: s, dados }) => {
    const texto = typeof dados?.error === 'string' ? dados.error.trim() : '';
    if (api === 'signup' && s === 403) return mostrar('v-fechado');
    if (api === 'password/forgot' && s === 503) return mostrar('v-indisponivel');
    if (s === 0) return erroGeral(REDE);
    if (s === 429) return erroGeral(texto || LIMITE);
    if (s >= 500) return erroGeral((s === 502 || s === 503) && texto || FALHA);
    if (api === 'signup' && s === 409) {
      const r = ['Este e-mail já tem uma conta. ', { texto: 'Entre', href: '/entrar' }];
      return erroGeral(publico?.reset_available === false ? [...r, '.'] : [...r, ' ou ', { texto: 'recupere a senha', href: '/recuperar-senha' }, '.']);
    }
    if (s === 400 && /caracteres|e-mail v[áa]lido/i.test(texto)) { // o servidor recusou um campo específico
      const nome = /senha/i.test(texto) ? 'password' : /nome/i.test(texto) ? 'name' : 'email';
      if (campo(nome)) { erroCampo(nome, texto); campo(nome).focus(); return balancar(); }
    }
    if (api === 'password/reset') { token = ''; return mostrar('v-invalido'); }
    if (api === 'login' && s === 401) { campo('password').value = ''; return erroGeral('Usuário ou senha incorretos.'); }
    erroGeral(texto || FALHA);
  };
  const enviar = async form => {
    if (enviando) return;
    const api = form.dataset.api;
    $('.faixa').hidden = true;
    const erros = errosDe(api);
    form.querySelectorAll('input').forEach(c => erroCampo(c.name, erros[c.name] || ''));
    const primeiro = [...form.querySelectorAll('input')].find(c => erros[c.name]);
    if (primeiro) { primeiro.focus(); return balancar(); }

    const corpo = {};
    if (campo('name')) corpo.name = campo('name').value.trim();
    if (campo('email')) corpo.email = emailDigitado = campo('email').value.trim();
    if (campo('password')) { corpo.password = campo('password').value; verSenha(false); } // volta a ocultar: o navegador só oferece salvar campo de senha
    if (campo('accept')) corpo.accept = true;
    if (api === 'password/reset') corpo.token = token;
    ocupado(form, true);
    const r = await pedir(api, corpo);
    if (r.status >= 200 && r.status < 300) return sucesso(api, r.dados);
    ocupado(form, false);
    recusa(api, r);
  };
  const verSenha = sim => {
    const c = campo('password'), b = $('.olho');
    c.type = sim ? 'text' : 'password';
    b.textContent = sim ? 'Ocultar' : 'Mostrar';
    b.setAttribute('aria-label', (sim ? 'Ocultar' : 'Mostrar') + ' senha');
  };

  // ---------- partida ----------
  addEventListener('DOMContentLoaded', async () => {
    tela = document.getElementById('tela'); status = document.getElementById('status');
    document.querySelector('meta[name=theme-color]').content = getComputedStyle(raiz).getPropertyValue('--bg').trim();

    tela.addEventListener('submit', e => { e.preventDefault(); enviar(e.target); });
    tela.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (b?.matches('.olho')) verSenha(campo('password').type === 'password');
      else if (b?.dataset.ir) mostrar(b.dataset.ir);
    });
    tela.addEventListener('input', e => { if (e.target.getAttribute('aria-invalid')) erroCampo(e.target.name, ''); });
    // Outro link de redefinição aberto nesta mesma aba só troca o fragmento, sem recarregar.
    addEventListener('hashchange', () => {
      if (rota !== '/redefinir-senha' || !location.hash) return;
      const t = lerToken();
      if (t && !enviando) { token = t; mostrar('v-redefinir'); }
    });
    // Voltar pelo histórico pode trazer a página congelada no meio do envio.
    addEventListener('pageshow', e => { if (e.persisted && enviando) location.reload(); });

    // Espera um instante por /api/public para a tela já nascer certa; se demorar, mostra e corrige depois.
    await Promise.race([buscaPublico, new Promise(ok => setTimeout(ok, 500))]);
    // Quem já está logado não precisa do formulário. Com aviso, fica: evita vaivém entre /entrar e /app.
    const irParaCasa = () => {
      const casa = rota === '/entrar' && !aviso && CASAS.find(c => c === publico?.home);
      if (casa) location.replace(casa);
      return !!casa;
    };
    if (irParaCasa()) return;
    const id = telaInicial();
    mostrar(id);
    if (!publico) buscaPublico.then(() => {
      if (!publico) return;
      condicionais();
      const mexeu = enviando || [...tela.querySelectorAll('input')].some(c => c.type === 'checkbox' ? c.checked : c.value);
      if (!mexeu && irParaCasa()) return;
      if ($('form') && !mexeu && telaInicial() !== id) mostrar(telaInicial());
    });
  });
})();
