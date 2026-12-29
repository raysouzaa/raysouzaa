// Grava o microfone em partes de poucos minutos e salva cada pedaço no aparelho na hora.
// Se a tela apagar, entrar uma ligação ou o app fechar, o que já foi gravado continua salvo,
// e a gravação recomeça sozinha assim que o iPhone deixar.
import * as deposito from "./deposito.js";

// Partes curtas: o texto e a descrição aparecem enquanto a reunião acontece.
const MINUTOS_POR_PARTE = 0.75;
const ESPERA_PAUSA_MS = 12000; // passou da hora de trocar: espera até isto por uma pausa na fala
const PEDACO_MS = 4000;
const CONGELOU_MS = 10000; // tanto tempo sem som chegar: o aparelho parou a página
const FORMATOS = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];

export const IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const APARELHO = IOS ? "iPhone" : "computador";

export const temGravador = () => !!(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);

/** aoMudar({estado, motivo}), aoFecharParte(parte), aoFalhar(de, ate), aoNivel(0..1), aoAlerta(texto|"") */
export class Gravador {
  constructor(reuniao, avisos) {
    this.reuniao = reuniao;
    this.avisos = avisos;
    this.estado = "parado"; // parado | gravando | interrompido
    this.fluxo = null;
    this.atual = null;
    this.abertas = new Set();
    this.memoria = []; // pedaços que o aparelho ainda não aceitou guardar
  }

  async comecar() {
    await this.pedirMicrofone();
    this.ligado = true;
    this.novaParte();
    this.mudar("gravando");
    this.ultimoDado = Date.now();
    this.relogio = setInterval(() => this.tique(), 1000);
    this.aoVoltar = () => { if (document.visibilityState === "visible") { this.acenderTela(); this.tique(); } };
    document.addEventListener("visibilitychange", this.aoVoltar);
    this.acenderTela();
  }

  async pedirMicrofone() {
    const fluxo = await navigator.mediaDevices.getUserMedia({
      // Sem cancelamento de eco nem de ruído: eles são feitos para quem fala perto e apagam quem está longe.
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true, channelCount: 1 },
    });
    this.soltarMicrofone();
    this.fluxo = fluxo;
    const faixa = fluxo.getAudioTracks()[0];
    faixa.onended = () => { if (this.fluxo === fluxo) this.interromper(`o ${APARELHO} desligou o microfone`); };
    faixa.onmute = () => {
      // O iOS silencia o microfone durante uma ligação ou quando o app sai da frente.
      setTimeout(() => { if (this.fluxo === fluxo && faixa.muted) this.interromper(`o ${APARELHO} silenciou o microfone`); }, 1500);
    };
    this.medir(fluxo);
  }

  soltarMicrofone() {
    const f = this.fluxo;
    this.fluxo = null;
    f?.getTracks().forEach((t) => t.stop());
  }

  novaParte() {
    const mime = FORMATOS.find((f) => MediaRecorder.isTypeSupported(f)) || "";
    const mr = new MediaRecorder(this.fluxo, { ...(mime && { mimeType: mime }), audioBitsPerSecond: 48000 });
    const parte = { reuniao: this.reuniao, n: Math.max(Date.now(), (this.atual?.parte.n || 0) + 1), inicio: Date.now(), tipo: "gravacao", mime: mr.mimeType || mime, fechada: false, enviada: false };
    const g = { mr, parte, i: 0, fila: deposito.guardar("partes", parte).catch(() => {}) };
    g.fim = new Promise((r) => (g.acabou = r));
    mr.ondataavailable = (e) => {
      if (e.data.size) this.salvar(g, g.i++, e.data);
      if (this.atual !== g) return;
      const vazio = Date.now() - this.ultimoDado;
      if (this.estado === "gravando" && vazio > CONGELOU_MS) return this.interromper("a tela apagou ou o app saiu da frente");
      this.ultimoDado = Date.now();
      this.tique(); // com a aba atrás de outra janela, o navegador atrasa os relógios, mas não o som
    };
    mr.onerror = () => { if (this.atual === g) this.interromper("a gravação falhou"); };
    mr.onstop = async () => {
      await g.fila;
      this.abertas.delete(g);
      if (g.i) {
        parte.fechada = true;
        await deposito.guardar("partes", parte).catch(() => {});
        this.avisos.aoFecharParte?.(parte);
      } else {
        await deposito.apagarParte(parte.reuniao, parte.n).catch(() => {});
      }
      g.acabou();
      if (this.atual === g && this.estado === "gravando") this.interromper("a gravação parou");
    };
    mr.start(PEDACO_MS);
    this.abertas.add(g);
    this.atual = g;
  }

  salvar(g, i, blob) {
    g.fila = g.fila.then(async () => {
      const p = { reuniao: g.parte.reuniao, n: g.parte.n, i, dados: await blob.arrayBuffer() };
      this.memoria.push(p);
      await this.esvaziarMemoria();
    });
  }

  async esvaziarMemoria() {
    while (this.memoria.length) {
      try {
        await deposito.guardar("pedacos", this.memoria[0]);
        this.memoria.shift();
      } catch {
        this.avisos.aoAlerta?.(`O ${APARELHO} está sem espaço e não consegui guardar o som. Libere espaço sem fechar este app.`);
        return;
      }
    }
  }

  trocarParte() {
    const velha = this.atual;
    try {
      this.novaParte(); // começa a nova antes de fechar a velha, para não perder sílaba
      velha.mr.stop();
    } catch {
      this.interromper("não consegui abrir a próxima parte");
    }
  }

  tique() {
    const agora = Date.now();
    if (!this.ligado) return;
    if (this.memoria.length) this.esvaziarMemoria();
    if (this.estado === "interrompido") return this.retomar();
    // Conta pelo som que chega, e não pelo relógio: numa aba escondida o relógio atrasa e a gravação segue boa.
    if (agora - this.ultimoDado > CONGELOU_MS) return this.interromper("o som parou de chegar");
    const passou = agora - this.atual.parte.inicio - MINUTOS_POR_PARTE * 60000;
    if (passou > 0 && (this.quieto || passou > ESPERA_PAUSA_MS)) this.trocarParte();
  }

  interromper(motivo) {
    if (!this.ligado || this.estado === "interrompido") return;
    this.buraco = this.ultimoDado;
    this.mudar("interrompido", motivo);
    this.fecharAtual();
    this.soltarMicrofone();
    this.retomar();
  }

  fecharAtual() {
    const g = this.atual;
    if (g && g.mr.state !== "inactive") try { g.mr.stop(); } catch { /* já parou */ }
    return g?.fim;
  }

  async retomar() {
    if (this.retomando || !this.ligado) return;
    if (IOS && document.visibilityState !== "visible") return; // o iOS só devolve o microfone com o app na frente
    this.retomando = true;
    try {
      await this.pedirMicrofone();
      if (!this.ligado) return this.soltarMicrofone();
      this.novaParte();
      this.ultimoDado = Date.now();
      this.avisos.aoFalhar?.(this.buraco, Date.now());
      this.mudar("gravando");
      this.acenderTela();
    } catch {
      /* em ligação o iOS nega o microfone: o tique tenta de novo a cada segundo */
    } finally {
      this.retomando = false;
    }
  }

  async parar() {
    if (this.estado === "interrompido") this.avisos.aoFalhar?.(this.buraco, Date.now());
    this.ligado = false;
    clearInterval(this.relogio);
    document.removeEventListener("visibilitychange", this.aoVoltar);
    this.mudar("parado");
    const fins = [...this.abertas].map((g) => g.fim);
    this.fecharAtual();
    await Promise.race([Promise.all(fins), new Promise((r) => setTimeout(r, 5000))]);
    this.soltarMicrofone();
    this.contexto?.close().catch(() => {});
    this.contexto = null;
    try { await this.tela?.release(); } catch { /* já apagou */ }
    this.tela = null;
  }

  mudar(estado, motivo = "") {
    this.estado = estado;
    this.avisos.aoMudar?.({ estado, motivo });
  }

  async acenderTela() {
    if (!this.ligado || (this.tela && !this.tela.released)) return;
    try { this.tela = await navigator.wakeLock.request("screen"); } catch { this.tela = null; }
    this.avisos.aoTela?.(!!this.tela);
  }

  // Medidor de volume: mostra que o microfone está ouvindo e avisa se só chega silêncio.
  medir(fluxo) {
    try {
      this.contexto ||= new (window.AudioContext || window.webkitAudioContext)();
      this.contexto.resume?.();
      const analisador = this.contexto.createAnalyser();
      analisador.fftSize = 1024;
      this.contexto.createMediaStreamSource(fluxo).connect(analisador);
      const dados = new Float32Array(analisador.fftSize);
      let mudoDesde = Date.now(), avisou = false, media = 0;
      const ler = () => {
        if (this.fluxo !== fluxo) { if (avisou) this.avisos.aoAlerta?.(""); return; }
        analisador.getFloatTimeDomainData(dados);
        const forca = Math.sqrt(dados.reduce((a, x) => a + x * x, 0) / dados.length);
        this.avisos.aoNivel?.(Math.min(1, forca * 12));
        media += (forca - media) * 0.02;
        this.quieto = forca < media * 0.4; // pausa na fala: boa hora para trocar de parte sem cortar palavra
        if (forca > 0.0005) {
          mudoDesde = Date.now();
          if (avisou) { avisou = false; this.avisos.aoAlerta?.(""); }
        } else if (!avisou && this.contexto?.state === "running" && Date.now() - mudoDesde > 15000) {
          avisou = true;
          this.avisos.aoAlerta?.("Não estou ouvindo nada. Veja se o microfone está tampado ou preso a um fone.");
        }
        setTimeout(ler, 150);
      };
      ler();
    } catch { /* sem medidor, a gravação segue igual */ }
  }
}

/** Partes que ficaram abertas porque o app fechou no meio: o que foi salvo vira uma parte normal. */
export async function recuperar() {
  const salvas = [];
  for (const p of await deposito.listar("partes")) {
    if (p.fechada) continue;
    if ((await deposito.pedacosDe(p.reuniao, p.n)).length) {
      await deposito.guardar("partes", { ...p, fechada: true });
      salvas.push(p);
    } else {
      await deposito.apagarParte(p.reuniao, p.n);
    }
  }
  return salvas;
}
