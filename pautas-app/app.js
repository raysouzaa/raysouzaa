// Pautas: transcreve reuniões presenciais no navegador e gera pautas/demandas.
// Transcrição: reconhecimento de voz do próprio navegador (Safari/Chrome), grátis.
// Resumo: Claude Haiku 5.5 pela API da Anthropic (opcional, chave salva só no aparelho).

// SDK oficial da Anthropic (@anthropic-ai/sdk 1.11.0), empacotado em vendor/ para não depender de CDN.
const SDK_URL = "./vendor/anthropic-sdk.js";
const MODEL = "claude-haiku-5-5";
const STORE_KEY = "pautas.meetings.v1";
const SETTINGS_KEY = "pautas.settings.v1";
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

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { toast("Não consegui salvar no aparelho."); }
}

let toastTimer;
function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), ms);
}

// ---------- estado ----------
const settings = Object.assign(
  { apiKey: "", defaultPeople: "", keywords: DEFAULT_KEYWORDS },
  load(SETTINGS_KEY, {})
);
let meetings = load(STORE_KEY, []);
let current = meetings[0] || newMeeting();

function newMeeting() {
  const people = settings.defaultPeople.split(",").map((p) => p.trim()).filter(Boolean);
  const m = {
    id: uid(), name: "", createdAt: Date.now(),
    people, speaker: "", segments: [], demands: [], result: null,
  };
  meetings.unshift(m);
  persist();
  return m;
}
function persist() { save(STORE_KEY, meetings); }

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
  renderPeople();
  renderTranscript();
  renderDemands();
  renderResult();
}

function renderPeople() {
  const list = $("#people-list");
  if (!current.people.length) {
    list.innerHTML = `<span class="hint">Adicione os participantes para marcar quem fala (opcional).</span>`;
    return;
  }
  list.innerHTML = current.people
    .map((p) => `<button class="chip ${p === current.speaker ? "on" : ""}" data-person="${esc(p)}">${esc(p)}</button>`)
    .join("");
}

let interimText = "";
function renderTranscript() {
  const box = $("#transcript");
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  if (!current.segments.length && !interimText) {
    box.innerHTML = `<p class="empty">Toque em <b>Gravar</b> e deixe o iPhone no meio da mesa.</p>`;
    return;
  }
  box.innerHTML =
    current.segments.map((s) => `
      <div class="seg ${s.hl ? "hl" : ""}">
        <div class="meta">${hhmm(s.t)}${s.who ? ` · <span class="who">${esc(s.who)}</span>` : ""}</div>
        <div>${esc(s.text)}</div>
        <button class="seg-act" data-demand-from="${s.id}">+ demanda</button>
      </div>`).join("") +
    (interimText ? `<div class="seg interim">${esc(interimText)}…</div>` : "");
  if (nearBottom || recording) box.scrollTop = box.scrollHeight;
}

function renderDemands() {
  const ul = $("#demands");
  $("#demand-count").textContent = current.demands.length;
  $("#demands-empty").hidden = current.demands.length > 0;
  ul.innerHTML = current.demands.map((d) => `
    <li class="demand" data-id="${d.id}">
      <textarea class="input" rows="2" data-field="text" placeholder="O que precisa ser feito">${esc(d.text)}</textarea>
      <div class="row">
        <input class="input" data-field="owner" placeholder="Responsável" value="${esc(d.owner)}" list="people-datalist">
        <input class="input" data-field="due" placeholder="Prazo" value="${esc(d.due)}">
      </div>
      <button class="del" data-del="${d.id}">Remover</button>
    </li>`).join("") +
    `<datalist id="people-datalist">${current.people.map((p) => `<option value="${esc(p)}">`).join("")}</datalist>`;
}

function renderResult() {
  const r = current.result;
  $("#result-card").hidden = !r;
  if (!r) return;
  const list = (arr) => arr.length ? `<ul>${arr.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="hint">Nenhum.</p>`;
  $("#result").innerHTML = `
    <p>${esc(r.resumo)}</p>
    <h3>Pautas</h3>
    ${r.pautas.map((p) => `<p><b>${esc(p.titulo)}</b></p>${list(p.pontos)}`).join("") || `<p class="hint">Nenhuma.</p>`}
    <h3>Decisões</h3>${list(r.decisoes)}
    <h3>Pendências / dúvidas</h3>${list(r.pendencias)}
    <p class="tag">Gerado por ${esc(r.model || MODEL)} em ${dateStr(r.at)} ${hhmm(r.at)}. As demandas foram atualizadas acima.</p>`;
}

// ---------- transcrição ----------
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
let recording = false;
let wakeLock = null;
let lastFinal = "";

function setStatus(text, isRec) {
  const el = $("#status");
  el.textContent = text;
  el.classList.toggle("rec", !!isRec);
  const btn = $("#btn-record");
  btn.textContent = isRec ? "■ Parar" : "● Gravar";
  btn.classList.toggle("recording", !!isRec);
  btn.classList.toggle("primary", !isRec);
}

function addSegment(text, who = current.speaker) {
  text = text.trim();
  if (!text) return null;
  const seg = { id: uid(), t: Date.now(), who, text, hl: !!(kwRe && kwRe.test(norm(text))) };
  current.segments.push(seg);
  persist();
  renderTranscript();
  return seg;
}

function startRecognition() {
  rec = new SR();
  rec.lang = "pt-BR";
  rec.continuous = true;
  rec.interimResults = true;
  rec.maxAlternatives = 1;

  rec.onresult = (e) => {
    let interim = "";
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      const txt = r[0].transcript;
      if (r.isFinal) {
        // O Safari às vezes repete o mesmo resultado final; ignora duplicata.
        if (norm(txt.trim()) !== norm(lastFinal.trim())) addSegment(txt);
        lastFinal = txt;
      } else {
        interim += txt;
      }
    }
    interimText = interim;
    renderTranscript();
  };

  rec.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") {
      recording = false;
      setStatus("Sem permissão do microfone", false);
      toast("Permita o microfone: Ajustes › Safari › Microfone (ou o ícone 'aA' na barra de endereço).", 6000);
    } else if (e.error === "network") {
      toast("Sem internet: o reconhecimento de voz do Safari precisa de conexão.", 5000);
    }
    // "no-speech" e "aborted" são normais: o onend religa.
  };

  rec.onend = () => {
    // O navegador encerra sozinho depois de silêncio ou ~1 min; religamos enquanto estiver gravando.
    if (interimText) { addSegment(interimText); interimText = ""; }
    if (recording) setTimeout(() => { if (recording) safeStart(); }, 250);
  };

  safeStart();
}

function safeStart() {
  try { rec.start(); } catch { /* já iniciado */ }
}

async function toggleRecord() {
  if (!SR) {
    toast("Este navegador não tem reconhecimento de voz. No iPhone use o Safari; no computador, Chrome ou Edge.", 6000);
    return;
  }
  if (recording) {
    recording = false;
    try { rec && rec.stop(); } catch {}
    releaseWakeLock();
    setStatus("Parado", false);
    return;
  }
  recording = true;
  lastFinal = "";
  setStatus("Gravando", true);
  startRecognition();
  requestWakeLock();
}

async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request("screen"); } catch { wakeLock = null; }
  if (!wakeLock) toast("Deixe a tela do iPhone ligada durante a reunião (Ajustes › Tela › Bloqueio automático › Nunca).", 6000);
}
function releaseWakeLock() { try { wakeLock?.release(); } catch {} wakeLock = null; }
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && recording) {
    requestWakeLock();
    safeStart();
  }
});

// ---------- demandas ----------
function addDemand(text, segId = null, owner = "") {
  current.demands.push({ id: uid(), text: text || "", owner: owner || "", due: "", segId });
  persist();
  renderDemands();
}

function markDemand() {
  const last = current.segments[current.segments.length - 1];
  const text = interimText || (last && last.text) || "";
  if (!text) { addDemand(""); toast("Demanda em branco criada. Preencha abaixo."); return; }
  addDemand(text, last?.id, last?.who);
  toast("Demanda marcada ★");
}

// ---------- Claude ----------
const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["resumo", "pautas", "decisoes", "demandas", "pendencias"],
  properties: {
    resumo: { type: "string" },
    pautas: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["titulo", "pontos"],
        properties: { titulo: { type: "string" }, pontos: { type: "array", items: { type: "string" } } },
      },
    },
    decisoes: { type: "array", items: { type: "string" } },
    demandas: {
      type: "array",
      items: {
        type: "object", additionalProperties: false, required: ["descricao", "responsavel", "prazo"],
        properties: { descricao: { type: "string" }, responsavel: { type: "string" }, prazo: { type: "string" } },
      },
    },
    pendencias: { type: "array", items: { type: "string" } },
  },
};

const SYSTEM_PROMPT = `Você organiza atas de reuniões presenciais em português do Brasil.
Você recebe a transcrição automática de uma reunião (pode ter erros de reconhecimento de voz, palavras trocadas e frases cortadas) e uma lista de demandas que alguém marcou à mão durante a reunião.

Devolva:
- resumo: 2 a 4 frases sobre o que a reunião tratou.
- pautas: os assuntos discutidos, na ordem em que apareceram, cada um com os pontos principais.
- decisoes: o que foi decidido ou combinado.
- demandas: tarefas concretas que alguém precisa fazer. Inclua todas as demandas marcadas à mão (reescritas de forma clara) e as que você identificar na fala. Escreva cada uma começando com um verbo. "responsavel" é o nome da pessoa se ficou claro, senão "". "prazo" é como foi dito ("sexta-feira", "15/12", "semana que vem"), senão "".
- pendencias: perguntas sem resposta ou assuntos que ficaram para depois.

Não invente nomes, prazos ou fatos que não estejam na transcrição. Corrija erros óbvios de transcrição só quando o sentido for claro.`;

function buildUserMessage() {
  const lines = current.segments.map((s) => `[${hhmm(s.t)}]${s.who ? ` ${s.who}:` : ""} ${s.text}`);
  const marked = current.demands.filter((d) => d.text.trim())
    .map((d) => `- ${d.text}${d.owner ? ` (responsável: ${d.owner})` : ""}${d.due ? ` (prazo: ${d.due})` : ""}`);
  return [
    `Reunião: ${current.name || "(sem nome)"} — ${dateStr(current.createdAt)}`,
    current.people.length ? `Participantes: ${current.people.join(", ")}` : "",
    "",
    "<transcricao>", lines.join("\n") || "(vazia)", "</transcricao>",
    "",
    "<demandas_marcadas>", marked.join("\n") || "(nenhuma)", "</demandas_marcadas>",
  ].join("\n");
}

let sdkPromise;
async function generateWithClaude() {
  if (!settings.apiKey) {
    toast("Coloque sua chave da API nas configurações (⚙).", 4000);
    openDialog("#dlg-settings");
    return;
  }
  if (!current.segments.length && !current.demands.length) {
    toast("Ainda não há nada transcrito.");
    return;
  }
  const btn = $("#btn-ai");
  btn.disabled = true;
  btn.textContent = "Gerando… (alguns segundos)";
  try {
    sdkPromise ||= import(SDK_URL);
    const { default: Anthropic } = await sdkPromise;
    // A chave fica só neste aparelho; o app chama a API direto do navegador.
    const client = new Anthropic({ apiKey: settings.apiKey, dangerouslyAllowBrowser: true });
    try {
      const response = await client.messages.create({
        model: MODEL,
        max_tokens: 16000,
        system: SYSTEM_PROMPT,
        output_config: { effort: "low", format: { type: "json_schema", schema: RESULT_SCHEMA } },
        messages: [{ role: "user", content: buildUserMessage() }],
      });

      if (response.stop_reason === "refusal") {
        throw new Error("O modelo recusou este pedido" + (response.stop_details?.explanation ? `: ${response.stop_details.explanation}` : "."));
      }
      if (response.stop_reason === "max_tokens") {
        throw new Error("A resposta ficou grande demais. Tente dividir a reunião.");
      }
      const textBlock = response.content.find((b) => b.type === "text");
      if (!textBlock) throw new Error("Resposta vazia do modelo.");
      const data = JSON.parse(textBlock.text);

      current.result = { ...data, at: Date.now(), model: response.model };
      current.demands = data.demandas.map((d) => ({
        id: uid(), text: d.descricao, owner: d.responsavel, due: d.prazo, segId: null, ai: true,
      }));
      persist();
      closeDialogs();
      renderDemands();
      renderResult();
      $("#result-card").scrollIntoView({ behavior: "smooth" });
      toast("Pauta gerada ✨");
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) throw new Error("Chave da API inválida. Confira nas configurações.");
      if (err instanceof Anthropic.PermissionDeniedError) throw new Error("Esta chave não tem permissão para este modelo.");
      if (err instanceof Anthropic.RateLimitError) throw new Error("Limite de uso atingido. Espere um pouco e tente de novo.");
      if (err instanceof Anthropic.APIConnectionError) throw new Error("Sem conexão com a API. Verifique a internet.");
      if (err instanceof Anthropic.APIError) {
        const msg = /credit balance/i.test(err.message) ? "Sem créditos na conta da API (console.anthropic.com › Billing)." : err.message;
        throw new Error(msg);
      }
      throw err;
    }
  } catch (err) {
    console.error(err);
    toast(err.message || "Erro ao gerar a pauta.", 7000);
  } finally {
    btn.disabled = false;
    btn.textContent = "✨ Gerar pauta e demandas (Claude)";
  }
}

// ---------- exportar ----------
function exportText() {
  const r = current.result;
  const out = [`*${current.name || "Reunião"}* — ${dateStr(current.createdAt)}`];
  if (current.people.length) out.push(`Participantes: ${current.people.join(", ")}`);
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
  if (r?.pendencias.length) { out.push("", "*Pendências*"); r.pendencias.forEach((x) => out.push(`• ${x}`)); }
  if (!r && current.segments.length) {
    out.push("", "*Transcrição*");
    current.segments.forEach((s) => out.push(`[${hhmm(s.t)}]${s.who ? ` ${s.who}:` : ""} ${s.text}`));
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
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `demandas-${(current.name || "reuniao").replace(/[^\w-]+/g, "_")}-${new Date(current.createdAt).toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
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
      <small>${dateStr(m.createdAt)} ${hhmm(m.createdAt)} · ${m.segments.length} falas · ${m.demands.length} demandas</small>
    </button></li>`).join("");
}

function stopIfRecording() { if (recording) toggleRecord(); }

// ---------- eventos ----------
$("#btn-record").addEventListener("click", toggleRecord);
$("#btn-mark").addEventListener("click", markDemand);
$("#btn-more").addEventListener("click", () => openDialog("#dlg-more"));
$("#btn-ai").addEventListener("click", () => { stopIfRecording(); generateWithClaude(); });
$("#btn-share").addEventListener("click", share);
$("#btn-copy").addEventListener("click", copy);
$("#btn-csv").addEventListener("click", downloadCsv);
$("#btn-new").addEventListener("click", () => {
  stopIfRecording(); current = newMeeting(); closeDialogs(); render(); toast("Nova reunião");
});
$("#btn-delete").addEventListener("click", () => {
  if (!confirm("Apagar esta reunião? Não dá para desfazer.")) return;
  stopIfRecording();
  meetings = meetings.filter((m) => m.id !== current.id);
  current = meetings[0] || newMeeting();
  persist(); closeDialogs(); render();
});

$("#btn-history").addEventListener("click", () => { renderHistory(); openDialog("#dlg-history"); });
$("#history-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-open]");
  if (!b) return;
  stopIfRecording();
  current = meetings.find((m) => m.id === b.dataset.open) || current;
  closeDialogs(); render();
});

$("#btn-settings").addEventListener("click", () => {
  $("#api-key").value = settings.apiKey;
  $("#default-people").value = settings.defaultPeople;
  $("#keywords").value = settings.keywords;
  openDialog("#dlg-settings");
});
$("#btn-save-settings").addEventListener("click", () => {
  settings.apiKey = $("#api-key").value.trim();
  settings.defaultPeople = $("#default-people").value.trim();
  settings.keywords = $("#keywords").value.trim() || DEFAULT_KEYWORDS;
  save(SETTINGS_KEY, settings);
  kwRe = keywordRegex();
  current.segments.forEach((s) => (s.hl = !!(kwRe && kwRe.test(norm(s.text)))));
  if (!current.people.length && settings.defaultPeople) {
    current.people = settings.defaultPeople.split(",").map((p) => p.trim()).filter(Boolean);
  }
  persist(); closeDialogs(); render(); toast("Salvo ✓");
});

$("#meeting-name").addEventListener("input", (e) => {
  current.name = e.target.value;
  $("#title").textContent = current.name || "Pautas";
  persist();
});

$("#btn-add-person").addEventListener("click", () => {
  const name = (prompt("Nome do participante:") || "").trim();
  if (!name || current.people.includes(name)) return;
  current.people.push(name);
  persist(); renderPeople(); renderDemands();
});
$("#people-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-person]");
  if (!b) return;
  const p = b.dataset.person;
  current.speaker = current.speaker === p ? "" : p;
  persist(); renderPeople();
});
// Segurar o nome remove o participante.
let pressTimer;
$("#people-list").addEventListener("pointerdown", (e) => {
  const b = e.target.closest("[data-person]");
  if (!b) return;
  pressTimer = setTimeout(() => {
    if (confirm(`Remover ${b.dataset.person}?`)) {
      current.people = current.people.filter((x) => x !== b.dataset.person);
      if (current.speaker === b.dataset.person) current.speaker = "";
      persist(); renderPeople();
    }
  }, 700);
});
["pointerup", "pointerleave", "pointercancel"].forEach((ev) =>
  $("#people-list").addEventListener(ev, () => clearTimeout(pressTimer)));

$("#transcript").addEventListener("click", (e) => {
  const b = e.target.closest("[data-demand-from]");
  if (!b) return;
  const s = current.segments.find((x) => x.id === b.dataset.demandFrom);
  if (s) { addDemand(s.text, s.id, s.who); toast("Demanda adicionada ★"); }
});

$("#manual-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#manual-input");
  if (addSegment(input.value)) input.value = "";
});

$("#demands").addEventListener("input", (e) => {
  const li = e.target.closest("[data-id]");
  const field = e.target.dataset.field;
  if (!li || !field) return;
  const d = current.demands.find((x) => x.id === li.dataset.id);
  if (d) { d[field] = e.target.value; persist(); }
});
$("#demands").addEventListener("click", (e) => {
  const id = e.target.dataset.del;
  if (!id) return;
  current.demands = current.demands.filter((d) => d.id !== id);
  persist(); renderDemands();
});

window.addEventListener("beforeunload", (e) => { if (recording) e.preventDefault(); });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

if (!SR) setStatus("Sem reconhecimento de voz neste navegador", false);
render();
