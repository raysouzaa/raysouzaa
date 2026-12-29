// Guarda tudo no aparelho (IndexedDB): reuniões, áudio em pedaços e ajustes.
// O áudio é gravado aqui a cada poucos segundos, antes de qualquer envio.

let conexao = null;

function abrir() {
  conexao ||= new Promise((certo, errado) => {
    const p = indexedDB.open("pautas", 1);
    p.onupgradeneeded = () => {
      const b = p.result;
      b.createObjectStore("reunioes", { keyPath: "id" });
      b.createObjectStore("partes", { keyPath: ["reuniao", "n"] });
      b.createObjectStore("pedacos", { keyPath: ["reuniao", "n", "i"] });
      b.createObjectStore("ajustes");
    };
    p.onsuccess = () => {
      p.result.onclose = () => (conexao = null);
      certo(p.result);
    };
    p.onerror = () => { conexao = null; errado(p.error); };
  });
  return conexao;
}

async function usar(loja, modo, acao) {
  for (let vez = 0; ; vez++) {
    try {
      const b = await abrir();
      return await new Promise((certo, errado) => {
        const t = b.transaction(loja, modo);
        const r = acao(t.objectStore(loja));
        t.oncomplete = () => certo(r?.result);
        t.onabort = () => errado(t.error || new Error("Não consegui guardar."));
      });
    } catch (e) {
      // O iOS às vezes derruba a conexão quando o app volta do fundo: abre outra e repete uma vez.
      conexao = null;
      if (vez || e?.name === "QuotaExceededError") throw e;
    }
  }
}

const FIM = Number.MAX_SAFE_INTEGER;
const daParte = (r, n) => IDBKeyRange.bound([r, n, 0], [r, n, FIM]);

export const listar = (loja) => usar(loja, "readonly", (s) => s.getAll());
export const guardar = (loja, valor, chave) => usar(loja, "readwrite", (s) => s.put(valor, chave));
export const ajuste = (chave) => usar("ajustes", "readonly", (s) => s.get(chave));

export const partesDe = (r) => usar("partes", "readonly", (s) => s.getAll(IDBKeyRange.bound([r, 0], [r, FIM])));
export const pedacosDe = (r, n) => usar("pedacos", "readonly", (s) => s.getAll(daParte(r, n)));

export async function audioDe(parte) {
  const ps = await pedacosDe(parte.reuniao, parte.n);
  return new Blob(ps.map((p) => p.dados), { type: parte.mime });
}

export async function apagarParte(r, n) {
  await usar("pedacos", "readwrite", (s) => s.delete(daParte(r, n)));
  await usar("partes", "readwrite", (s) => s.delete([r, n]));
}

export async function apagarReuniao(r) {
  for (const p of await partesDe(r)) await apagarParte(r, p.n);
  await usar("reunioes", "readwrite", (s) => s.delete(r));
}
