// Pautas: grava reuniões e transforma em resumo, pautas, decisões e demandas.
// Este arquivo cuida das telas. A gravação está em gravador.js, o que fica no aparelho em
// deposito.js e a conversa com o servidor em nuvem.js.
import * as deposito from "./deposito.js";
import { Gravador, IOS, recuperar, temGravador } from "./gravador.js";
import { api, enviarAudio, enviarPendentes } from "./nuvem.js";

const DEFAULT_KEYWORDS =
  "precisa, precisamos, tem que, temos que, vamos fazer, vai fazer, fica com, fica responsável, responsável, até sexta, até segunda, até amanhã, prazo, entregar, enviar, mandar, resolver, verificar, providenciar, agendar, ligar para, combinado";

// ---------- util ----------
const $ = (s) => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 10);
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const hhmm = (ts) => new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
const dateStr = (ts) => new Date(ts).toLocaleDateString("pt-BR");

let toastTimer;
function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

const relogio = (s) => {
  const p = (x) => String(Math.floor(x)).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p((s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
};

// ---------- estado ----------
// Cada reunião tem o que a pessoa escreve (name, segments, demands, marcadas) e, em `sit`, o que vem do
// servidor (áudios transcritos e pauta). `pendente` = mudou aqui e ainda não foi para o servidor.
const settings = { keywords: DEFAULT_KEYWORDS };
let meetings = [];
let current = null;
let gravador = null;
let recording = false;
let entrou = true;

function newMeeting() {
  const m = { id: uid() + uid().slice(0, 4), name: "", createdAt: Date.now(), segments: [], demands: [], marcadas: [] };
  meetings.unshift(m);
  return m;
}

function guardar(m) {
  return deposito.guardar("reunioes", m).catch(() => toast("Não consegui salvar no aparelho.", 5000));
}
function persist(m = current) {
  m.pendente = (m.pendente || 0) + 1;
  guardar(m);
  agendarSincronia(1500);
}

/** Tudo o que foi dito, em ordem: anotações, avisos de falha e áudios transcritos. */
function falas(m = current) {
  const out = m.segments.map((s) => ({ ...s, hora: hhmm(s.t) }));
  for (const p of m.sit?.partes || []) {
    for (const [i, x] of p.trechos.entries()) {
      const t = p.inicio + x.s * 1000;
      out.push({ id: `${p.n}.${i}`, t, text: x.texto, hora: p.tipo === "arquivo" ? relogio(x.s) : hhmm(t) });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function keywordRegex() {
  const words = settings.keywords.split(",").map((w) => norm(w.trim())).filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return words.length ? new RegExp(`\\b(${words.join("|")})\\b`) : null;
}
let kwRe = keywordRegex();

// ---------- render ----------
function render() {
  $("#meeting-name").value = current.name;
  $("#title").textContent = current.name || "Pautas";
  renderTranscript();
  renderDemands();
  renderVivo();
  renderResult();
}

function renderTranscript() {
  const box = $("#transcript");
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const lista = falas();
  box.innerHTML = lista.length ? lista.map((s) => s.falha
    ? `<div class="seg falha">${esc(s.text)}</div>`
    : `
      <div class="seg ${kwRe?.test(norm(s.text)) ? "hl" : ""}">
        <div class="meta">${esc(s.hora)}</div>
        <div>${esc(s.text)}</div>
        <button class="seg-act" data-demand-from="${esc(s.id)}">+ demanda</button>
      </div>`).join("")
    : recording
      ? `<p class="empty">Gravando. O texto aparece aqui aos poucos, cerca de um minuto depois da fala.</p>`
      : IOS
        ? `<p class="empty">Para apagar a tela durante a reunião, use <b>Gravar com a tela apagada</b>. O botão <b>Gravar</b> daqui só funciona com a tela ligada e este app aberto.</p>`
        : `<p class="empty">Toque em <b>Gravar</b> e deixe o computador perto de quem fala. Pode usar outras janelas; só não feche esta aba nem a tampa. Numa chamada, use o alto-falante: com fone, o microfone só ouve você.</p>`;
  if (nearBottom || recording) box.scrollTop = box.scrollHeight;
  renderAndamento();
}

// O que ainda falta acontecer com esta reunião, em uma linha.
let envio = null; // {nome, parte} de um arquivo sendo enviado
let naFila = 0; // áudios desta reunião que ainda estão só no aparelho
async function renderAndamento() {
  const m = current;
  const locais = await deposito.partesDe(m.id).catch(() => []);
  if (m !== current) return;
  naFila = locais.filter((p) => p.fechada && !p.enviada).length;
  const conta = (e) => (m.sit?.partes || []).filter((p) => e.includes(p.estado)).length;
  const frases = [];
  if (envio) frases.push(`Enviando ${envio.nome}: ${Math.round(envio.parte * 100)}%. Deixe o app aberto.`);
  if (naFila) frases.push(`${naFila} ${naFila > 1 ? "áudios guardados" : "áudio guardado"} no aparelho, esperando ${entrou ? "conexão para enviar" : "você entrar"}.`);
  const t = conta(["fila", "transcrevendo"]);
  if (t) frases.push(`Transcrevendo ${t} ${t > 1 ? "áudios" : "áudio"}…${recording ? "" : " Pode fechar o app."}`);
  if (m.querPauta && !naFila) frases.push("Pedindo a pauta e o planejamento…");
  if (["aguardando", "gerando"].includes(m.sit?.pauta?.estado)) frases.push(t || naFila ? "A pauta e o planejamento saem assim que o texto ficar pronto." : "Fazendo a pauta e o planejamento…");
  const el = $("#andamento");
  el.hidden = !frases.length && !conta(["erro"]);
  el.textContent = frases.join(" ");
  if (conta(["erro"])) {
    el.insertAdjacentHTML("beforeend", ` ${conta(["erro"])} áudio(s) não foram transcritos. <button class="link" id="btn-de-novo">Tentar de novo</button>`);
  }
}

function renderDemands() {
  const ul = $("#demands");
  $("#demand-count").textContent = current.demands.length;
  $("#demands-empty").hidden = current.demands.length > 0;
  ul.innerHTML = current.demands.map((d) => `
    <li class="demand" data-id="${d.id}">
      <textarea class="input" rows="2" data-field="text" placeholder="O que precisa ser feito">${esc(d.text)}</textarea>
      <div class="row">
        <input class="input" data-field="owner" placeholder="Responsável" value="${esc(d.owner)}">
        <input class="input" data-field="due" placeholder="Prazo" value="${esc(d.due)}">
      </div>
      <button class="del" data-del="${d.id}">Remover</button>
    </li>`).join("");
}

const quem = (e) => [e.responsavel && `resp.: ${e.responsavel}`, e.prazo && `prazo: ${e.prazo}`].filter(Boolean).join(" · ");

// O que o servidor vai descrevendo enquanto a reunião acontece.
function renderVivo() {
  const v = current.sit?.aovivo;
  const pronta = current.sit?.pauta?.estado === "pronta" && !recording;
  $("#vivo-card").hidden = !recording && (!v?.linhas?.length || pronta);
  if ($("#vivo-card").hidden) return;
  $("#vivo-titulo").textContent = recording ? "Acontecendo agora" : "O que aconteceu";
  $("#vivo-agora").textContent = v?.agora || (recording ? "Ouvindo. A descrição começa depois do primeiro minuto de conversa." : "");
  $("#vivo-linhas").innerHTML = (v?.linhas || []).map((x) => `<li><small>${hhmm(x.t)}</small> ${esc(x.texto)}</li>`).join("");
  $("#vivo-linhas").scrollTop = 1e6;
  $("#vivo-demandas").innerHTML = (v?.demandas?.length ? `<p class="hint">Demandas até agora</p><ul>${v.demandas.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>` : "")
    + (v?.erro ? `<p class="hint">A descrição parou: ${esc(v.erro)} A gravação continua.</p>` : "");
}

function renderResult() {
  const r = current.sit?.pauta?.resultado;
  $("#result-card").hidden = !r;
  if (!r) return;
  const list = (arr) => arr.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="hint">Nenhum.</p>`;
  const em = current.sit.pauta.em;
  $("#result").innerHTML = `
    <p>${esc(r.resumo)}</p>
    <h3>Pautas</h3>
    ${r.pautas.map((p) => `<p><b>${esc(p.titulo)}</b></p>${list(p.pontos)}`).join("") || `<p class="hint">Nenhuma.</p>`}
    <h3>Decisões</h3>${list(r.decisoes)}
    <h3>Pendências / dúvidas</h3>${list(r.pendencias)}
    ${r.planejamento?.etapas.length ? `<h3>Planejamento</h3>
      <p>${esc(r.planejamento.objetivo)}</p>
      <ol>${r.planejamento.etapas.map((e) => `<li><b>${esc(e.etapa)}</b>${e.sugestao ? ` <span class="selo">sugestão</span>` : ""}<br>${esc(e.como)}${quem(e) ? `<br><small>${esc(quem(e))}</small>` : ""}</li>`).join("")}</ol>` : ""}
    <p class="tag">Gerado por ${esc(r.model)} em ${dateStr(em)} ${hhmm(em)}. As demandas foram atualizadas acima.</p>`;
}

// ---------- gravação ----------
function setStatus(text, isRec) {
  const el = $("#status");
  el.textContent = text;
  el.classList.toggle("rec", !!isRec);
  const btn = $("#btn-record");
  btn.textContent = isRec ? "■ Parar" : "● Gravar";
  btn.classList.toggle("recording", !!isRec);
  btn.classList.toggle("primary", !isRec);
}

const alertas = {};
function alerta(tipo, texto) {
  alertas[tipo] = texto;
  const el = $("#alerta");
  el.textContent = Object.values(alertas).filter(Boolean).join("\n\n");
  el.hidden = !el.textContent;
}

function addSegment(text, extra = {}, m = current) {
  text = text.trim();
  if (!text) return null;
  const seg = { id: uid(), t: Date.now(), text, ...extra };
  m.segments.push(seg);
  persist(m);
  if (m === current) renderTranscript();
  return seg;
}

async function comecar() {
  if (!temGravador()) return toast("Este navegador não grava áudio. No iPhone, atualize o iOS e abra pelo Safari.", 6000);
  const m = current;
  let desde = Date.now();
  gravador = new Gravador(m.id, {
    aoMudar({ estado, motivo }) {
      if (estado === "gravando") alerta("parou", "");
      if (estado === "interrompido") {
        alerta("parou", `A gravação parou às ${hhmm(Date.now())}: ${motivo}. O que já foi gravado está salvo. Estou tentando voltar; deixe este app aberto na tela.`);
        setStatus("Interrompida", true);
        navigator.vibrate?.([300, 100, 300]);
      }
    },
    aoFecharParte() { renderAndamento(); sincronizar(); }, // sem relógio: numa aba escondida ele atrasa
    aoFalhar(de, ate) {
      if (ate - de < 5000) return;
      addSegment(`[Pode faltar um trecho sem gravação entre ${hhmm(de)} e ${hhmm(ate)}]`, { t: de, falha: true }, m);
    },
    aoNivel(v) {
      $("#nivel span").style.width = `${Math.round(v * 100)}%`;
      if (gravador?.estado === "gravando") setStatus(`Gravando ${relogio((Date.now() - desde) / 1000)}`, true);
    },
    aoAlerta(t) { alerta("som", t); },
    aoTela(ok) { alerta("tela", ok ? "" : IOS ? "Se a tela apagar, esta gravação para. Para gravar com a tela apagada, use o app Gravador do iPhone." : "O computador pode dormir e parar a gravação. Deixe-o na tomada, com a tampa aberta."); },
  });
  $("#btn-record").disabled = true;
  try {
    persist(m);
    await gravador.comecar();
    desde = Date.now();
    recording = true;
    setStatus("Gravando 0:00", true);
    $("#nivel").hidden = false;
    renderTranscript();
    renderVivo();
    if (!localStorage.getItem("dica-nao-perturbe")) {
      localStorage.setItem("dica-nao-perturbe", "1");
      toast(IOS ? "Ligue o Não Perturbe: uma ligação interrompe a gravação." : "Deixe na tomada e com a tampa aberta. Com fone, o microfone só ouve você.", 7000);
    }
  } catch (e) {
    gravador = null;
    setStatus("Sem microfone", false);
    toast(e?.name === "NotAllowedError"
      ? (IOS ? "O iPhone não liberou o microfone. Veja em Ajustes › Apps › Safari › Microfone." : "O navegador não liberou o microfone. Clique no ícone ao lado do endereço e permita o microfone.")
      : "Não consegui abrir o microfone. Feche outros apps que gravam e tente de novo.", 7000);
  } finally {
    $("#btn-record").disabled = false;
  }
}

async function parar() {
  const g = gravador;
  gravador = null;
  recording = false;
  setStatus("Salvando…", false);
  await g.parar();
  setStatus("Parado", false);
  $("#nivel").hidden = true;
  Object.keys(alertas).forEach((k) => alerta(k, ""));
  renderTranscript();
  agendarSincronia(0);
}

async function toggleRecord() {
  if (!recording) return comecar();
  const m = current;
  await parar();
  m.querPauta = true; // guardado: se faltar internet agora, o pedido segue quando ela voltar
  await guardar(m);
  toast("Gravação salva. A pauta e o planejamento saem sozinhos.", 6000);
  render();
}

// ---------- áudio pronto e texto colado ----------
async function enviarArquivo(arq) {
  if (envio) return toast("Espere terminar o envio do outro áudio.");
  const m = current;
  if (!m.name) { m.name = arq.name.replace(/\.[^.]+$/, ""); render(); }
  // O mesmo arquivo na mesma reunião continua de onde parou, em vez de entrar duas vezes.
  const marca = `${arq.name}|${arq.size}`;
  m.arquivos ||= {};
  const n = (m.arquivos[marca] ||= Date.now());
  persist(m);
  envio = { nome: arq.name, parte: 0 };
  renderAndamento();
  try {
    for (let vez = 1; ; vez++) {
      try {
        await enviarAudio(m.id, { n, inicio: n, tipo: "arquivo" }, arq, (p) => { envio.parte = p; renderAndamento(); });
        break;
      } catch (e) {
        if (e.codigo || vez >= 5) throw e;
        await new Promise((r) => setTimeout(r, 2000 * vez)); // a conexão caiu: continua do mesmo ponto
      }
    }
    toast(await pedirPautaSozinha(m, n)
      ? "Áudio enviado. A pauta sai sozinha quando o texto ficar pronto."
      : "Áudio enviado. A transcrição já começou.", 5000);
  } catch (e) {
    if (e.codigo === 401) pedirEntrada();
    toast(`${e.message} Escolha o mesmo arquivo de novo para continuar o envio.`, 8000);
  } finally {
    envio = null;
    await buscarSituacao(m).catch(() => {});
    agendarSincronia(0);
  }
}

// ---------- demandas ----------
function addDemand(text) {
  current.demands.push({ id: uid(), text: text || "", owner: "", due: "" });
  persist();
  renderDemands();
}

function markDemand() {
  const last = falas().filter((s) => !s.falha).pop();
  const text = recording ? "" : last?.text || "";
  if (!text) { addDemand(""); toast("Demanda em branco criada. Preencha abaixo."); return; }
  addDemand(text);
  toast("Demanda marcada ★");
}

// ---------- pauta ----------
async function pedirPauta(m) {
  await enviarReuniao(m, true);
  const espera = (await deposito.partesDe(m.id)).filter((p) => p.fechada).map((p) => p.n);
  m.sit = await api(`reunioes/${m.id}/pauta`, { metodo: "POST", json: { espera } });
  m.querPauta = false;
  await guardar(m);
}

async function gerarPauta() {
  const m = current;
  const refazer = m.sit?.pauta?.estado === "pronta" && m.demands.some((d) => d.ai);
  if (refazer && !confirm("Gerar de novo? A lista de demandas será refeita. O que você escreveu ou corrigiu entra na nova lista.")) return;
  const btn = $("#btn-ai");
  btn.disabled = true;
  try {
    await pedirPauta(m);
    closeDialogs();
    toast("Pedido feito. A pauta aparece aqui quando ficar pronta.", 4000);
    if (m === current) render();
    agendarSincronia(0);
  } catch (e) {
    if (e.codigo === 401) return pedirEntrada();
    toast(e.message, 7000);
  } finally {
    btn.disabled = false;
  }
}

/** Depois de um áudio pronto, pede a primeira pauta sem mais um toque. Se já houve uma, quem decide refazer é a pessoa. */
async function pedirPautaSozinha(m, n) {
  if (m.sit?.pauta || (recording && m === current)) return false;
  try {
    await enviarReuniao(m, true);
    m.sit = await api(`reunioes/${m.id}/pauta`, { metodo: "POST", json: { espera: [n] } });
    await guardar(m);
    return true;
  } catch {
    return false; // o áudio já está no servidor; o botão de gerar continua valendo
  }
}

/** Pauta nova chegou: as demandas dela entram na lista, e as da pessoa ficam guardadas para a próxima vez. */
function aplicarPauta(m) {
  const p = m.sit?.pauta;
  if (p?.estado === "erro" && m.erroVisto !== p.em) {
    m.erroVisto = p.em;
    guardar(m);
    if (m === current) toast(p.erro, 9000);
  }
  if (p?.estado !== "pronta" || !p.resultado || (m.pautaAplicada || 0) >= p.em) return;
  m.pautaAplicada = p.em;
  m.marcadas = [...(m.marcadas || []), ...m.demands.filter((d) => !d.ai && d.text.trim())];
  m.demands = p.resultado.demandas.map((d) => ({ id: uid(), text: d.descricao, owner: d.responsavel, due: d.prazo, ai: true }));
  persist(m);
  if (m === current) {
    render();
    if (document.visibilityState === "visible" && !recording) $("#result-card").scrollIntoView({ behavior: "smooth" });
    toast("Pauta pronta ✨");
  }
}

// ---------- sincronia ----------
let timer = null, rodando = false, deNovo = false;
function agendarSincronia(ms) {
  clearTimeout(timer);
  timer = setTimeout(sincronizar, ms);
}

async function enviarReuniao(m, sempre = false) {
  if (!m.pendente && !sempre) return;
  const versao = m.pendente;
  const { id, name, createdAt, segments, demands, marcadas, arquivos, pautaAplicada } = m;
  await api(`reunioes/${id}`, { metodo: "PUT", json: { name, createdAt, segments, demands, marcadas, arquivos, pautaAplicada } });
  if (m.pendente === versao) m.pendente = 0;
  await guardar(m);
}

async function buscarSituacao(m) {
  const antes = JSON.stringify(m.sit || null);
  const sit = await api(`reunioes/${m.id}/situacao`);
  if (JSON.stringify(sit) !== antes) {
    m.sit = sit;
    await guardar(m);
    if (m === current) { renderTranscript(); renderVivo(); renderResult(); }
  } else if (m === current) renderAndamento();
  aplicarPauta(m);
}

const emAndamento = (m) =>
  m.sit?.partes.some((p) => ["recebendo", "fila", "transcrevendo"].includes(p.estado)) || ["aguardando", "gerando"].includes(m.sit?.pauta?.estado);

async function sincronizar() {
  if (rodando) { deNovo = true; return; }
  rodando = true;
  let espera = 60000;
  try {
    for (const id of (await deposito.ajuste("apagadas")) || []) {
      await api(`reunioes/${id}`, { metodo: "DELETE" });
      await deposito.guardar("ajustes", ((await deposito.ajuste("apagadas")) || []).filter((x) => x !== id), "apagadas");
    }
    for (const m of meetings) if (m.pendente) {
      try { await enviarReuniao(m); } catch (e) { if (e.codigo !== 410) throw e; }
    }
    await receberReunioes();
    entrou = true;
    for (const m of meetings) if (m.querPauta && !(recording && m === current)) {
      try { await pedirPauta(m); } catch (e) {
        if (e.codigo !== 410) throw e;
        m.querPauta = false;
      }
      if (m === current) render();
    }
    await enviarPendentes((p) => {
      const m = meetings.find((x) => x.id === p.reuniao);
      if (m) buscarSituacao(m).catch(() => {});
    });
    for (const m of meetings) if (emAndamento(m) || m === current) await buscarSituacao(m);
    if (recording || meetings.some(emAndamento)) espera = 4000;
  } catch (e) {
    if (e.codigo === 401) { entrou = false; pedirEntrada(); }
    else espera = 10000;
    renderAndamento();
  } finally {
    rodando = false;
    agendarSincronia(deNovo ? 0 : espera);
    deNovo = false;
  }
}

async function receberReunioes() {
  const desde = (await deposito.ajuste("desde")) || 0;
  const { reunioes } = await api(`reunioes?desde=${desde}`);
  let mudou = false;
  for (const r of reunioes) {
    const m = meetings.find((x) => x.id === r.id);
    if (r.apagada) {
      // Se esta reunião está sendo gravada aqui agora, o aparelho não apaga nada.
      if (m && !(recording && m === current)) { await esquecer(m); mudou = true; }
    } else if (!m) {
      const nova = { id: r.id, pendente: 0, ...r.doc };
      meetings.push(nova);
      await guardar(nova);
      await buscarSituacao(nova);
      mudou = true;
    } else if (!m.pendente) {
      const igual = ["name", "segments", "demands"].every((k) => JSON.stringify(m[k]) === JSON.stringify(r.doc[k]));
      Object.assign(m, r.doc);
      if (!igual) { await guardar(m); mudou ||= m === current; }
    }
    await deposito.guardar("ajustes", r.atualizado, "desde");
  }
  meetings.sort((a, b) => b.createdAt - a.createdAt);
  if (mudou && !document.activeElement?.closest("#demands, #meeting-name")) render();
}

async function esquecer(m) {
  meetings = meetings.filter((x) => x !== m);
  await deposito.apagarReuniao(m.id);
  if (m === current) current = meetings[0] || newMeeting();
}

function pedirEntrada() {
  entrou = false;
  if (!$("#dlg-entrar").open && !recording) openDialog("#dlg-entrar");
}

// ---------- exportar ----------
function exportText() {
  const r = current.sit?.pauta?.resultado;
  const lista = falas();
  const out = [`*${current.name || "Reunião"}* — ${dateStr(current.createdAt)}`];
  if (r) {
    out.push("", r.resumo, "", "*Pautas*");
    r.pautas.forEach((p) => { out.push(`• ${p.titulo}`); p.pontos.forEach((x) => out.push(`   - ${x}`)); });
    if (r.decisoes.length) { out.push("", "*Decisões*"); r.decisoes.forEach((x) => out.push(`• ${x}`)); }
  }
  out.push("", "*Demandas*");
  if (!current.demands.length) out.push("(nenhuma)");
  current.demands.forEach((d, i) => {
    const extra = [d.owner && `resp.: ${d.owner}`, d.due && `prazo: ${d.due}`].filter(Boolean).join(" · ");
    out.push(`${i + 1}. ${d.text}${extra ? ` (${extra})` : ""}`);
  });
  if (r?.planejamento?.etapas.length) {
    out.push("", "*Planejamento*", r.planejamento.objetivo);
    r.planejamento.etapas.forEach((e, i) => out.push(`${i + 1}. ${e.etapa}${quem(e) ? ` (${quem(e)})` : ""}${e.sugestao ? " _sugestão_" : ""}`, `   - ${e.como}`));
  }
  if (r?.pendencias.length) { out.push("", "*Pendências*"); r.pendencias.forEach((x) => out.push(`• ${x}`)); }
  if (!r && lista.length) {
    out.push("", "*Transcrição*");
    lista.forEach((s) => out.push(s.falha ? s.text : `[${s.hora}] ${s.text}`));
  }
  return out.join("\n");
}

async function share() {
  const text = exportText();
  if (navigator.share) {
    try { await navigator.share({ title: current.name || "Reunião", text }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  await copy();
}

async function copy() {
  try { await navigator.clipboard.writeText(exportText()); toast("Copiado ✓"); }
  catch { toast("Não consegui copiar."); }
}

function downloadCsv() {
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["Reunião", "Data", "Demanda", "Responsável", "Prazo"]]
    .concat(current.demands.map((d) => [current.name, dateStr(current.createdAt), d.text, d.owner, d.due]));
  // ";" e BOM para o Excel em português abrir certo.
  const csv = "﻿" + rows.map((r) => r.map(cell).join(";")).join("\r\n");
  baixar(new Blob([csv], { type: "text/csv;charset=utf-8" }), `demandas-${(current.name || "reuniao").replace(/[^\w-]+/g, "_")}-${new Date(current.createdAt).toISOString().slice(0, 10)}.csv`);
}

function baixar(blob, nome) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = nome;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
}

async function guardarAudio() {
  const partes = (await deposito.partesDe(current.id)).filter((p) => p.fechada);
  if (!partes.length) return toast("Não há áudio desta reunião neste aparelho.");
  const base = `${(current.name || "reuniao").replace(/[^\p{L}\p{N}-]+/gu, "_")}-${new Date(current.createdAt).toISOString().slice(0, 10)}`;
  const arqs = [];
  for (const [i, p] of partes.entries()) {
    const ext = p.mime.includes("webm") ? "webm" : "m4a";
    arqs.push(new File([await deposito.audioDe(p)], `${base}-parte${String(i + 1).padStart(2, "0")}.${ext}`, { type: p.mime.split(";")[0] }));
  }
  if (navigator.canShare?.({ files: arqs })) {
    try { await navigator.share({ files: arqs }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  arqs.forEach((f) => baixar(f, f.name));
}

async function apagarAudio() {
  const partes = (await deposito.partesDe(current.id)).filter((p) => p.fechada);
  if (!partes.length) return toast("Não há áudio desta reunião neste aparelho.");
  await buscarSituacao(current).catch(() => {});
  const prontas = new Set((current.sit?.partes || []).filter((p) => p.estado === "pronta").map((p) => p.n));
  if (!partes.every((p) => prontas.has(p.n))) return toast("Ainda há áudio sem transcrição. Só dá para apagar depois que o texto estiver pronto.", 6000);
  if (!confirm("Apagar o áudio desta reunião? O texto e a pauta ficam. Não dá para desfazer.")) return;
  for (const p of partes) await deposito.apagarParte(p.reuniao, p.n);
  closeDialogs();
  toast("Áudio apagado.");
}

// ---------- diálogos ----------
function openDialog(sel) { closeDialogs(); $(sel).showModal(); }
function closeDialogs() { document.querySelectorAll("dialog[open]").forEach((d) => d.close()); }
document.querySelectorAll("dialog").forEach((d) => {
  d.addEventListener("click", (e) => { if (e.target === d || e.target.matches("[data-close]")) d.close(); });
});

function renderHistory() {
  $("#history-list").innerHTML = meetings.map((m) => `
    <li><button data-open="${m.id}">
      <b>${esc(m.name || "Reunião sem nome")}</b>${m.id === current.id ? " (aberta)" : ""}
      <small>${dateStr(m.createdAt)} ${hhmm(m.createdAt)} · ${falas(m).length} falas · ${m.demands.length} demandas</small>
    </button></li>`).join("");
}

async function abrirFinalizar() {
  await renderAndamento();
  const espera = naFila || current.sit?.partes.some((p) => ["fila", "transcrevendo"].includes(p.estado));
  $("#dica-ai").textContent = espera ? "O texto ainda está sendo feito. Pode pedir agora: a pauta sai sozinha quando ele terminar." : "";
  openDialog("#dlg-more");
}

const livre = () => !recording || (toast("Pare a gravação primeiro."), false);

// ---------- eventos ----------
$("#btn-record").addEventListener("click", toggleRecord);
$("#btn-mark").addEventListener("click", markDemand);
$("#btn-more").addEventListener("click", () => livre() && abrirFinalizar());
$("#btn-ai").addEventListener("click", gerarPauta);
$("#btn-share").addEventListener("click", share);
$("#btn-copy").addEventListener("click", copy);
$("#btn-csv").addEventListener("click", downloadCsv);
$("#btn-audio").addEventListener("click", guardarAudio);
$("#btn-apagar-audio").addEventListener("click", apagarAudio);
$("#btn-new").addEventListener("click", () => { current = newMeeting(); closeDialogs(); render(); toast("Nova reunião"); });
$("#btn-delete").addEventListener("click", async () => {
  if (!confirm("Apagar esta reunião, com o texto e o áudio, deste aparelho e do servidor? Não dá para desfazer.")) return;
  const { id } = current;
  await deposito.guardar("ajustes", [...((await deposito.ajuste("apagadas")) || []), id], "apagadas");
  await esquecer(current);
  closeDialogs();
  render();
  agendarSincronia(0);
});

$("#btn-history").addEventListener("click", () => { if (livre()) { renderHistory(); openDialog("#dlg-history"); } });
$("#history-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-open]");
  if (!b) return;
  current = meetings.find((m) => m.id === b.dataset.open) || current;
  closeDialogs(); render(); agendarSincronia(0);
});

$("#btn-settings").addEventListener("click", () => {
  $("#keywords").value = settings.keywords;
  openDialog("#dlg-settings");
});
$("#btn-save-settings").addEventListener("click", () => {
  settings.keywords = $("#keywords").value.trim() || DEFAULT_KEYWORDS;
  deposito.guardar("ajustes", settings.keywords, "keywords").catch(() => {});
  kwRe = keywordRegex();
  closeDialogs(); render(); toast("Salvo ✓");
});

$("#form-entrar").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("entrar", { metodo: "POST", json: { senha: $("#senha").value } });
    $("#senha").value = "";
    entrou = true;
    closeDialogs();
    agendarSincronia(0);
  } catch (err) { toast(err.message, 5000); }
});

$("#arquivo").addEventListener("change", (e) => {
  const arq = e.target.files[0];
  e.target.value = "";
  if (arq) enviarArquivo(arq);
});
$("#btn-tela-apagada").addEventListener("click", () => livre() && openDialog("#dlg-tela-apagada"));
$("#gravacao").addEventListener("change", (e) => {
  const arq = e.target.files[0];
  e.target.value = "";
  if (!arq) return;
  if (envio) return toast("Espere terminar o envio do outro áudio.");
  closeDialogs();
  // Cada gravação é uma reunião. O mesmo arquivo volta para a reunião em que o envio começou.
  const marca = `${arq.name}|${arq.size}`;
  const mesma = meetings.find((m) => m.arquivos?.[marca]);
  const vazia = !current.segments.length && !current.demands.length && !current.sit?.partes.length && !Object.keys(current.arquivos || {}).length && !naFila;
  current = mesma || (vazia ? current : newMeeting());
  render();
  enviarArquivo(arq);
});
$("#btn-colar").addEventListener("click", () => openDialog("#dlg-colar"));
$("#btn-usar-texto").addEventListener("click", () => {
  if (!addSegment($("#texto-colado").value)) return toast("Cole o texto primeiro.");
  $("#texto-colado").value = "";
  closeDialogs();
  toast("Texto adicionado ✓");
});
$("#andamento").addEventListener("click", async (e) => {
  if (e.target.id !== "btn-de-novo") return;
  for (const p of current.sit.partes.filter((x) => x.estado === "erro")) {
    try {
      await api(`reunioes/${current.id}/partes/${p.n}/de-novo`, { metodo: "POST" });
    } catch {
      // O servidor não tem mais o som: manda outra vez o que está no aparelho.
      const local = (await deposito.partesDe(current.id)).find((x) => x.n === p.n);
      if (local) await deposito.guardar("partes", { ...local, enviada: false });
      else toast("Este áudio não está mais guardado. Escolha o arquivo de novo.", 5000);
    }
  }
  agendarSincronia(0);
});

$("#meeting-name").addEventListener("input", (e) => {
  current.name = e.target.value;
  $("#title").textContent = current.name || "Pautas";
  persist();
});

$("#transcript").addEventListener("click", (e) => {
  const b = e.target.closest("[data-demand-from]");
  const s = b && falas().find((x) => x.id === b.dataset.demandFrom);
  if (s) { addDemand(s.text); toast("Demanda adicionada ★"); }
});

$("#manual-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#manual-input");
  if (addSegment(input.value)) input.value = "";
});

$("#demands").addEventListener("input", (e) => {
  const li = e.target.closest("[data-id]");
  const field = e.target.dataset.field;
  const d = li && field && current.demands.find((x) => x.id === li.dataset.id);
  if (d) { d[field] = e.target.value; d.ai = false; persist(); }
});
$("#demands").addEventListener("click", (e) => {
  const id = e.target.dataset.del;
  if (!id) return;
  current.demands = current.demands.filter((d) => d.id !== id);
  persist(); renderDemands();
});

window.addEventListener("beforeunload", (e) => { if (recording || envio) e.preventDefault(); });
window.addEventListener("online", () => agendarSincronia(0));
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") agendarSincronia(0); });

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

// ---------- início ----------
(async () => {
  $("#btn-tela-apagada").hidden = !IOS;
  try {
    meetings = (await deposito.listar("reunioes")).sort((a, b) => b.createdAt - a.createdAt);
    settings.keywords = (await deposito.ajuste("keywords")) || DEFAULT_KEYWORDS;
  } catch {
    alerta("banco", "Este navegador não deixa guardar dados. Não grave uma reunião aqui: saia da navegação privada e abra de novo.");
  }
  kwRe = keywordRegex();
  current = meetings[0] || newMeeting();
  render();
  // Pede ao iOS para não apagar estes dados sozinho.
  navigator.storage?.persist?.().catch(() => {});
  const salvas = await recuperar().catch(() => []);
  if (salvas.length) {
    current = meetings.find((m) => m.id === salvas.at(-1).reuniao) || current;
    const ate = salvas.at(-1).n;
    addSegment(`[O app fechou durante uma gravação que começou às ${hhmm(ate)}. O que foi gravado está salvo; o que veio depois do fechamento não.]`, { falha: true });
    render();
    toast("Recuperei uma gravação que tinha ficado aberta.", 6000);
  }
  sincronizar();
})();
