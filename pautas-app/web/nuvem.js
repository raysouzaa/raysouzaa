// Conversa com o servidor. Tudo aqui pode falhar sem perder nada: o aparelho guarda e tenta de novo.
import * as deposito from "./deposito.js";

export class ErroApi extends Error {
  constructor(codigo, corpo) {
    super(corpo?.erro || "O servidor não respondeu.");
    this.codigo = codigo;
    this.corpo = corpo || {};
  }
}

export async function api(caminho, { metodo = "GET", json, dados, prazo = 30000 } = {}) {
  let r;
  try {
    r = await fetch(`api/${caminho}`, {
      method: metodo,
      body: json ? JSON.stringify(json) : dados,
      headers: json ? { "Content-Type": "application/json" } : dados ? { "Content-Type": "application/octet-stream" } : {},
      signal: AbortSignal.timeout(prazo),
    });
  } catch {
    throw new ErroApi(0, { erro: "Sem conexão com o servidor." });
  }
  const corpo = await r.json().catch(() => null);
  if (!r.ok) throw new ErroApi(r.status, corpo);
  return corpo;
}

const PEDACO = 2 * 1024 * 1024;

/** Envia um áudio em pedaços. Se cair no meio, a próxima tentativa continua de onde o servidor parou. */
export async function enviarAudio(reuniao, { n, inicio, tipo }, blob, aoAndar) {
  let pos = 0, acertos = 0;
  for (;;) {
    const fim = pos + PEDACO >= blob.size;
    try {
      const r = await api(`reunioes/${reuniao}/partes/${n}?pos=${pos}&inicio=${inicio}&tipo=${tipo}&fim=${fim ? 1 : 0}`, {
        metodo: "PUT", dados: await blob.slice(pos, pos + PEDACO).arrayBuffer(), prazo: 120000,
      });
      if (r.completa) return aoAndar?.(1);
      pos = r.tamanho;
      aoAndar?.(pos / blob.size);
    } catch (e) {
      if (e.codigo !== 409 || !Number.isInteger(e.corpo.tamanho) || e.corpo.tamanho > blob.size || ++acertos > 3) throw e;
      pos = e.corpo.tamanho;
    }
  }
}

let enviando = null;
/** Manda, uma por vez, as partes gravadas que ainda não chegaram ao servidor. */
export function enviarPendentes(aoEnviar) {
  enviando ||= (async () => {
    for (const p of await deposito.listar("partes")) {
      if (!p.fechada || p.enviada) continue;
      try {
        await enviarAudio(p.reuniao, p, await deposito.audioDe(p));
      } catch (e) {
        if (e.codigo !== 410) throw e; // reunião apagada em outro aparelho: não há para onde mandar
      }
      await deposito.guardar("partes", { ...p, enviada: true });
      aoEnviar?.(p);
    }
  })().finally(() => (enviando = null));
  return enviando;
}
