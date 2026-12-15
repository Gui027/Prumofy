import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { UserError, http } from './util.js';

// Envio pela Resend: https://resend.com/docs/api-reference/emails/send-email
// Nenhum erro daqui leva link, token, chave, destinatário ou a mensagem original da Resend.
const ADDR = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const FROM = /^(?:[^<>\r\n]+<([^<>]+)>|([^<>]+))$/;
const conf = () => ({
  key: (process.env.RESEND_API_KEY || '').trim(),
  from: (process.env.MAIL_FROM || '').trim(),
  base: (process.env.RESEND_BASE || 'https://api.resend.com').trim().replace(/\/+$/, ''),
});
const fromOk = s => { const m = FROM.exec(s); return !!m && ADDR.test((m[1] || m[2]).trim()); };
// http sem TLS só na própria máquina (testes): a chave nunca sai em texto aberto.
const baseOk = s => {
  if (!URL.canParse(s)) return false;
  const u = new URL(s);
  return u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
};
const ready = c => /^[\x21-\x7e]+$/.test(c.key) && fromOk(c.from) && baseOk(c.base);

export const mailReady = () => ready(conf());

const esc = s => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const SUBJECT = 'Redefinição de senha do Prumofy';

const textOf = link => `Redefinição de senha

Recebemos um pedido para redefinir a senha da sua conta no Prumofy.
Para criar uma nova senha, abra o endereço abaixo:

${link}

O link vale por 30 minutos e só pode ser usado uma vez.

Se você não pediu a redefinição, ignore este e-mail. Sua senha continua a mesma.
Não encaminhe esta mensagem: quem tiver o link pode trocar a sua senha.

Prumofy
`;

// Tabelas e estilo na própria tag: é o que os clientes de e-mail, inclusive o Outlook, respeitam.
const htmlOf = link => {
  const l = esc(link), font = 'font-family:Arial,Helvetica,sans-serif;', p = `margin:0 0 16px;${font}font-size:16px;line-height:24px;color:#1a1224;`;
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<title>${SUBJECT}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f1f8;">
<div style="display:none;max-height:0;overflow:hidden;">O link para criar uma nova senha vale por 30 minutos.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f4f1f8">
<tr><td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:520px;border:1px solid #e4ddec;">
<tr><td style="padding:32px;">
<p style="margin:0 0 24px;${font}font-size:18px;line-height:24px;font-weight:bold;color:#7327bd;">Prumofy</p>
<h1 style="margin:0 0 16px;${font}font-size:22px;line-height:28px;color:#1a1224;">Redefinição de senha</h1>
<p style="${p}">Recebemos um pedido para redefinir a senha da sua conta no Prumofy.</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
<tr><td align="center" bgcolor="#7327bd" style="padding:14px 24px;">
<a href="${l}" target="_blank" style="${font}font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;">Criar nova senha</a>
</td></tr>
</table>
<p style="${p}">O link vale por 30 minutos e só pode ser usado uma vez.</p>
<p style="${p}">Se você não pediu a redefinição, ignore este e-mail. Sua senha continua a mesma.</p>
<p style="margin:24px 0 0;${font}font-size:13px;line-height:20px;color:#665c74;">Se o botão não funcionar, copie este endereço e cole no navegador:<br>
<a href="${l}" target="_blank" style="color:#7327bd;word-break:break-all;">${l}</a></p>
<p style="margin:16px 0 0;${font}font-size:13px;line-height:20px;color:#665c74;">Não encaminhe esta mensagem: quem tiver o link pode trocar a sua senha.</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
};

export async function sendReset(email, link) {
  const c = conf();
  if (!ready(c)) throw new UserError('O envio de e-mail não está configurado.', 503);
  if (typeof email !== 'string' || !ADDR.test(email)) throw new Error('E-mail de destino inválido.');
  if (typeof link !== 'string' || !/^https?:\/\/\S+$/.test(link) || !URL.canParse(link)) throw new Error('Link de redefinição inválido.');
  const opts = {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer ' + c.key,
      'Content-Type': 'application/json',
      'User-Agent': 'prumo/1.0', // sem User-Agent a Resend responde 403
      'Idempotency-Key': randomUUID(), // a mesma nas duas tentativas: não chega e-mail repetido
    },
    body: JSON.stringify({ from: c.from, to: [email], subject: SUBJECT, html: htmlOf(link), text: textOf(link) }),
  };
  for (let last = false; ; last = true) {
    let r = null;
    try { r = await http(c.base + '/emails', opts, 10000); } catch { /* tratado abaixo, sem repassar o erro original */ }
    if (r?.ok) return;
    const name = typeof r?.body?.name === 'string' && /^[a-z_]{1,40}$/.test(r.body.name) ? r.body.name : '';
    const again = !r || r.status >= 500 || name === 'rate_limit_exceeded' || name === 'concurrent_idempotent_requests';
    if (!again || last) throw new Error(r ? `A Resend recusou o envio (HTTP ${r.status}${name && ', ' + name}).` : 'Sem resposta da Resend.');
    await sleep(1000);
  }
}
