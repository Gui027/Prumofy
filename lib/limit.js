import { createHash } from 'node:crypto';

// Limitador por janela deslizante, em memória. Não usa timer: o que venceu sai a cada hit().
// Guarda só o resumo da chave: tamanho fixo, e nenhum e-mail ou IP fica em memória.
const idOf = key => createHash('sha256').update(String(key)).digest('base64url');

// maxKeys vale para cada um dos dois mapas. Chaves bloqueadas ficam à parte, para que uma
// enxurrada de chaves novas não empurre um bloqueio para fora da memória.
export function limiter({ max, windowMs, maxKeys = 10000, now = () => performance.now() }) {
  for (const n of [max, windowMs, maxKeys]) if (!Number.isSafeInteger(n) || n < 1) throw new TypeError('limiter: max, windowMs e maxKeys devem ser inteiros positivos');
  const open = new Map(), full = new Map(); // id -> instantes dos últimos hits; o mapa segue a ordem do último hit
  const live = (id, t) => (full.get(id) || open.get(id) || []).filter(x => t - x < windowMs);
  const sweep = (m, t) => {
    for (const [id, hits] of m) {
      if (m.size <= maxKeys && t - hits.at(-1) < windowMs) break;
      m.delete(id);
    }
  };
  return {
    blocked: key => live(idOf(key), now()).length >= max,
    hit(key) {
      const id = idOf(key), t = now(), hits = [...live(id, t), t].slice(-max);
      open.delete(id); full.delete(id);
      (hits.length >= max ? full : open).set(id, hits);
      sweep(open, t); sweep(full, t);
    },
    reset(key) { const id = idOf(key); open.delete(id); full.delete(id); },
    get size() { return open.size + full.size; },
  };
}
