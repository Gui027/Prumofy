// Área da conta: aba "Minha conta" e primeira entrada. O app.js chama prumoConta() e desenha o que vier daqui.
window.prumoConta = ({ $, S, api, esc, toast, leave }) => {
const steps = [['Conecte um checkout', 'Escolha Cakto, Kiwify ou Hotmart. Você pode usar mais de uma plataforma ao mesmo tempo.'],
  ['Conecte a Meta', 'Cole o token de acesso e escolha as contas de anúncios.'], ['Confira as UTMs', 'São elas que ligam cada venda à sua campanha.']];
const empty = () => `<section class="card vazio"><h2>Falta conectar um checkout e a Meta</h2><p class="note">Com vendas e anúncios conectados, o lucro de cada campanha aparece aqui.</p>
  <ol>${steps.map(([t, d]) => `<li><h3>${t}</h3><p class="note">${d}</p></li>`).join('')}</ol><div><button class="btn pri" data-tab="conn">Abrir Conexões</button></div></section>`;
const user = () => `<input type="text" name="username" autocomplete="username" value="${esc(S.cfg.account.email)}" readonly hidden>`;
const err = '<p class="erro" role="alert" hidden></p>';
const view = () => { const a = S.cfg.account; return `<section class="card"><div class="head"><h2>Seus dados</h2></div>
  <form data-conta="name" class="g2" novalidate><label>Nome<input name="name" autocomplete="name" value="${esc(a.name)}"></label><div class="mail"><span>E-mail de acesso</span><b>${esc(a.email)}</b></div>${err}<button class="btn pri">Salvar nome</button></form></section>
  <section class="card"><div class="head"><h2>Mudar senha</h2></div><form data-conta="password" class="g2" novalidate>${user()}<label>Senha atual<input name="current" type="password" autocomplete="current-password"></label>
  <label>Senha nova<input name="password" type="password" autocomplete="new-password" aria-describedby="sajuda"></label><p class="note" id="sajuda">Use de 10 a 200 caracteres. Ao salvar, as outras sessões são encerradas: quem estiver em outro aparelho ou navegador terá de entrar de novo. Esta continua aberta.</p>
  <label class="ver"><input type="checkbox" data-ver>Mostrar senhas</label>${err}<button class="btn pri">Mudar senha</button></form></section>
  ${a.admin === true ? '<section class="card item sair"><div><h2>Administração</h2><p class="note">Resultados de todas as contas do Prumofy.</p></div><a class="btn" href="/admin">Abrir administração</a></section>' : ''}
  <section class="card item sair"><div><h2>Sair</h2><p class="note">Encerra a sessão neste navegador.</p></div><button class="btn" data-sair>Sair</button></section>
  <section class="card perigo" aria-labelledby="hexcluir"><h2 id="hexcluir">Excluir conta</h2><p class="note">Apaga seu cadastro e todos os dados do painel. Não pode ser desfeito.</p>
  <ul><li><b>O que é apagado:</b> nome, e-mail, senha e sessões; as credenciais das conexões; vendas, gastos, despesas, regras e histórico.</li>
  <li><b>Cópias de segurança:</b> as que já existem expiram em até 14 dias.</li><li><b>O que não muda:</b> sua conta na Cakto e na Meta. Anúncios pausados continuam pausados. Apague a chave e o webhook na Cakto e revogue o token na Meta.</li></ul>
  <div><button class="btn stop" data-excluir>Excluir conta</button></div></section>`; };

function confirmDelete() {
  const d = $('#dlg');
  d.innerHTML = `<h2 id="dexcluir">Excluir sua conta?</h2><p>A conta ${esc(S.cfg.account.email)} e todos os dados dela serão apagados agora. As cópias de segurança expiram em até 14 dias. Não há como desfazer.</p>
  <form data-conta="delete" novalidate>${user()}<label>Digite sua senha para confirmar<input name="password" type="password" autocomplete="current-password" autofocus></label>${err}<div class="bar"><button class="btn stop">Excluir de vez</button><button type="button" class="btn" data-fechar>Cancelar</button></div></form>`;
  d.setAttribute('aria-labelledby', 'dexcluir');
  d.onclose = () => { d.innerHTML = ''; d.removeAttribute('aria-labelledby'); };
  d.returnValue = ''; d.showModal();
}
const fail = (cond, msg, field) => { if (cond) throw Object.assign(new Error(msg), { field }); };
const size = v => [...v].length;
const send = {
  async name(f, v) {
    const name = v.name.trim();
    fail(!name, 'Informe seu nome.', 'name'); fail(size(name) > 80, 'O nome pode ter até 80 caracteres.', 'name');
    await api('account', { name }); S.cfg.account.name = name; f.elements.name.value = name; toast('Nome salvo.');
  },
  async password(f, v) {
    fail(!v.current, 'Informe sua senha atual.', 'current'); fail(size(v.password) < 10, 'A senha precisa ter pelo menos 10 caracteres.', 'password'); fail(size(v.password) > 200, 'A senha pode ter até 200 caracteres.', 'password');
    await api('account/password', { current: v.current, password: v.password }); f.reset(); show(f, false); toast('Senha alterada. As outras sessões foram encerradas.');
  },
  async delete(f, v) {
    fail(!v.password, 'Informe sua senha.', 'password');
    await api('account/delete', { password: v.password }); leave('conta-excluida');
  },
};
const show = (f, on) => ['current', 'password'].forEach(n => { f.elements[n].type = on ? 'text' : 'password'; });

document.addEventListener('submit', async e => {
  const f = e.target, kind = f.dataset.conta; if (!kind) return; e.preventDefault(); if (f.dataset.envio) return;
  const p = f.querySelector('.erro'), bs = f.querySelectorAll('button'); p.hidden = true; f.querySelectorAll('[aria-invalid]').forEach(i => i.removeAttribute('aria-invalid'));
  f.dataset.envio = '1'; bs.forEach(b => b.disabled = true);
  try { await send[kind](f, Object.fromEntries(new FormData(f))); }
  catch (x) {
    // TypeError aqui é o fetch sem rede: o texto do navegador vem em inglês.
    p.textContent = x instanceof TypeError ? 'Não foi possível conectar. Confira sua internet e tente de novo.' : x.message; p.hidden = false;
    const i = f.elements[x.field || (kind === 'password' ? 'current' : kind === 'delete' ? 'password' : 'name')]; if (x.field) i.setAttribute('aria-invalid', 'true'); i.focus();
  }
  finally { delete f.dataset.envio; bs.forEach(b => b.disabled = false); }
});
document.addEventListener('change', e => { if ('ver' in e.target.dataset) show(e.target.form, e.target.checked); });
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if ('excluir' in b.dataset) confirmDelete();
  else if ('fechar' in b.dataset) $('#dlg').close();
  else if ('sair' in b.dataset) { b.disabled = true; try { await api('logout', {}); leave(); } catch (x) { b.disabled = false; toast(x instanceof TypeError ? 'Sem conexão: você ainda não saiu. Tente de novo.' : x.message); } }
});
return { empty, view };
};
