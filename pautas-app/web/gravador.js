// Grava o microfone em partes de poucos minutos e salva cada pedaço no aparelho na hora.
// Se a tela apagar, entrar uma ligação ou o app fechar, o que já foi gravado continua salvo,
// e a gravação recomeça sozinha assim que o iPhone deixar.
import * as deposito from "./deposito.js";

const MINUTOS_POR_PARTE = 3;
const PEDACO_MS = 4000;
const FORMATOS = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];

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
    this.ultimoDado = this.ultimoTique = Date.now();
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
    faixa.onended = () => { if (this.fluxo === fluxo) this.interromper("o iPhone desligou o microfone"); };
    faixa.onmute = () => {
      // O iOS silencia o microfone durante uma ligação ou quando o app sai da frente.
      setTimeout(() => { if (this.fluxo === fluxo && faixa.muted) this.interromper("o iPhone silenciou o microfone"); }, 1500);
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
      if (this.atual === g) this.ultimoDado = Date.now();
      if (e.data.size) this.salvar(g, g.i++, e.data);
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
        this.avisos.aoAlerta?.("O iPhone está sem espaço e não consegui guardar o som. Libere espaço sem fechar este app.");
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
    const parado = agora - this.ultimoTique; // o iOS congela a página com a tela apagada
    this.ultimoTique = agora;
    if (!this.ligado) return;
    if (this.memoria.length) this.esvaziarMemoria();
    if (this.estado === "interrompido") return this.retomar();
    if (parado > 10000) return this.interromper("a tela apagou ou o app saiu da frente", agora - parado);
    if (agora - this.ultimoDado > PEDACO_MS * 4) return this.interromper("o som parou de chegar");
    if (agora - this.atual.parte.inicio > MINUTOS_POR_PARTE * 60000) this.trocarParte();
  }

  interromper(motivo, desde = Infinity) {
    if (!this.ligado || this.estado === "interrompido") return;
    // Ao descongelar, um pedaço antigo pode chegar antes do tique e parecer som novo: vale o momento mais cedo.
    this.buraco = Math.min(this.ultimoDado, desde);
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
    if (this.retomando || !this.ligado || document.visibilityState !== "visible") return;
    this.retomando = true;
    try {
      await this.pedirMicrofone();
      if (!this.ligado) return this.soltarMicrofone();
      this.novaParte();
      this.ultimoDado = this.ultimoTique = Date.now();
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
      let mudoDesde = Date.now(), avisou = false;
      const ler = () => {
        if (this.fluxo !== fluxo) { if (avisou) this.avisos.aoAlerta?.(""); return; }
        analisador.getFloatTimeDomainData(dados);
        const forca = Math.sqrt(dados.reduce((a, x) => a + x * x, 0) / dados.length);
        this.avisos.aoNivel?.(Math.min(1, forca * 12));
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
