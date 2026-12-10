// Agentes — interface estilo mensageiro, com motion.
// Regras de motion (skill ui-ux-pro-max): só transform/opacity, mola na entrada, saída mais curta,
// lista com FLIP, nada anima de novo quando só o conteúdo muda, tudo respeita "reduzir movimento".
const $ = s => document.querySelector(s);
const api = async (url, opt = {}) => {
  const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...opt,
    body: opt.body && typeof opt.body !== "string" ? JSON.stringify(opt.body) : opt.body });
  return r.json();
};
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const icone = (nome, extra = "") => `<svg ${extra} aria-hidden="true"><use href="#i-${nome}"/></svg>`;
const semMovimento = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const celular = () => matchMedia("(max-width: 767px)").matches;

let agentes = [], atual = null, msgs = [];
const fluxos = new Map();     // agente_id -> { lembradas, partes: [...] }
const naoLidas = new Map();
let cerebroAberto = false, abaCerebro = "lista", memoriaFoco = null;

// ---------------- markdown simples ----------------
function md(t) {
  // esconde blocos internos (memória, esquecer, perguntar) até durante o streaming
  t = t.replace(/<memoria\b[\s\S]*?(<\/memoria>|$)/gi, "").replace(/<esquecer[^>]*>/gi, "")
       .replace(/<perguntar\b[\s\S]*?(<\/perguntar>|$)/gi, "");
  const blocos = [];
  t = t.replace(/```(\w*)\n?([\s\S]*?)(```|$)/g, (m, l, c) => { blocos.push(c); return `\u0000${blocos.length - 1}\u0000`; });
  let h = esc(t)
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[\s(])[_*]([^_*\n]+)[_*](?=[\s).,!?:]|$)/g, "$1<i>$2</i>")
    .replace(/^#{1,4} (.+)$/gm, "<h4>$1</h4>");
  h = h.split(/\n{2,}/).map(par => {
    const ls = par.trim().split("\n");
    if (ls.length >= 2 && ls.every(l => /^\s*\|.*\|\s*$/.test(l)) && /^[\s|:-]+$/.test(ls[1])) {
      const cel = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      return `<div class="tabela"><table><tr>${cel(ls[0]).map(c => `<th>${c}</th>`).join("")}</tr>${
        ls.slice(2).map(l => `<tr>${cel(l).map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`;
    }
    if (/^\s*([-*•]|\d+\.) /.test(par)) {
      const ordenada = /^\s*\d+\./.test(par);
      const itens = par.split(/\n(?=\s*(?:[-*•]|\d+\.) )/).map(i => `<li>${i.replace(/^\s*([-*•]|\d+\.) /, "")}</li>`).join("");
      return ordenada ? `<ol>${itens}</ol>` : `<ul>${itens}</ul>`;
    }
    return par.startsWith("<h4>") ? par : `<p>${par.replace(/\n/g, "<br>")}</p>`;
  }).join("");
  return h.replace(/\u0000(\d+)\u0000/g, (m, i) => `<pre><code>${esc(blocos[i])}</code></pre>`);
}
const hora = iso => iso ? new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";
function quando(iso) {
  if (!iso) return "";
  const d = new Date(iso), hoje = new Date();
  if (d.toDateString() === hoje.toDateString()) return hora(iso);
  if (d.toDateString() === new Date(hoje - 864e5).toDateString()) return "ontem";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}
const diasTxt = d => d == null ? "nunca usada" : d < 1 ? "usada hoje" : d < 2 ? "usada ontem" : `usada há ${Math.floor(d)} dias`;
const ag = id => agentes.find(a => a.id === id);
function estadoDe(id) {
  const f = fluxos.get(id); if (!f) return "";
  if (consultasAtivas(f).length) return "consultando";
  const ult = f.partes[f.partes.length - 1];
  return ult?.texto?.trim() ? "falando" : "pensando";
}
// consultas que ainda estão rodando (um coordenador pode ter várias ao mesmo tempo)
const consultasAtivas = f => f ? f.partes.filter(p => p.tipo === "consulta" && !p.fim) : [];
function rotuloFluxo(f) {
  const at = consultasAtivas(f);
  if (at.length > 1) return `coordenando ${at.length} agentes…`;
  if (at.length) return `conversando com ${at[0].info.nome}…`;
  const ult = f.partes[f.partes.length - 1];
  return ult?.ferramenta ? `usando ${ult.ferramenta}…` : "digitando…";
}
const avatarHtml = (a, estado = "", extra = "") =>
  `<div class="avatar ${extra}" style="--cor-bicho:${a.cor}">${Bichinhos.svg(a, { estado })}${a.emoji ? `<span class="selo">${esc(a.emoji)}</span>` : ""}</div>`;

// ---------------- toast ----------------
let tempoToast;
function avisar(texto) {
  const t = $("#toast");
  t.textContent = texto; t.classList.add("visivel");
  clearTimeout(tempoToast); tempoToast = setTimeout(() => t.classList.remove("visivel"), 2600);
}

// ---------------- lista de agentes (FLIP + realce deslizante) ----------------
async function carregarAgentes() {
  const r = await api("/api/agentes");
  agentes = r.agentes;
  $("#avisoFake").hidden = !r.fake;
  desenharLista();
  preencherSeletorCerebro();
  const trio = $("#trio");
  const chave = agentes.slice(0, 3).map(a => a.id + a.forma + a.cor).join();
  if (trio.dataset.chave !== chave) { trio.dataset.chave = chave; trio.innerHTML = agentes.slice(0, 3).map(a => avatarHtml(a)).join(""); }
}
function htmlItem(a) {
  const f = fluxos.get(a.id), n = naoLidas.get(a.id);
  const previa = f ? `<span class="previa digitando">${esc(rotuloFluxo(f))}</span>`
    : `<span class="previa">${esc((a.ultima || a.personalidade || "").replace(/[*_`#>|]/g, "").slice(0, 90))}</span>`;
  return `${avatarHtml(a, estadoDe(a.id))}
    <div class="item-meio">
      <div class="item-linha"><b>${esc(a.nome)}</b><small>${quando(a.ultima_em)}</small></div>
      <div class="item-linha">${previa}${n ? `<span class="bolinha" aria-label="${n} não lidas">${n}</span>` : ""}</div>
    </div>`;
}
function desenharLista() {
  const ul = $("#listaAgentes");
  const antes = new Map([...ul.children].map(li => [li.dataset.id, li.getBoundingClientRect().top]));
  const vistos = new Set();
  agentes.forEach((a, i) => {
    const id = String(a.id);
    vistos.add(id);
    let li = ul.querySelector(`li[data-id="${id}"]`);
    if (!li) {
      li = document.createElement("li");
      li.dataset.id = id; li.tabIndex = 0; li.setAttribute("role", "button");
      li.onclick = () => abrir(a.id);
      li.onkeydown = ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); abrir(a.id); } };
      if (antes.size) li.animate([{ opacity: 0, transform: "translateX(-12px)" }, { opacity: 1, transform: "none" }],
        { duration: semMovimento() ? 1 : 360, easing: "cubic-bezier(.22,1,.36,1)" });
      else li.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
        { duration: semMovimento() ? 1 : 380, delay: i * 40, easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" });
    }
    const html = htmlItem(a);
    if (li.dataset.html !== html) { li.innerHTML = html; li.dataset.html = html; }
    li.classList.toggle("ativo", a.id === atual);
    li.setAttribute("aria-current", a.id === atual ? "true" : "false");
    if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] || null);
  });
  [...ul.children].forEach(li => { if (!vistos.has(li.dataset.id)) li.remove(); });
  // FLIP: quem mudou de lugar desliza até a posição nova
  if (!semMovimento()) [...ul.children].forEach(li => {
    const y0 = antes.get(li.dataset.id);
    if (y0 == null) return;
    const dy = y0 - li.getBoundingClientRect().top;
    if (Math.abs(dy) > 1) li.animate([{ transform: `translateY(${dy}px)` }, { transform: "none" }],
      { duration: 460, easing: "linear(0, 0.06 2.4%, 0.24 5.6%, 0.52 10.4%, 0.79 16%, 0.94 21.6%, 1.01 27.2%, 1.03 33%, 1.01 44%, 1)" });
  });
  moverRealce();
}
function moverRealce() {
  const r = $("#realce"), li = $(`#listaAgentes li[data-id="${atual}"]`);
  if (!li) { r.style.opacity = 0; return; }
  r.style.height = li.offsetHeight + "px";
  r.style.transform = `translateY(${li.offsetTop + 4}px)`;
  r.style.opacity = 1;
}

// ---------------- conversa ----------------
async function abrir(id) {
  const trocou = atual !== id;
  atual = id; naoLidas.delete(id);
  const a = ag(id);
  $("#semConversa").hidden = true; $("#cabecalho").hidden = false; $("#caixa").hidden = false;
  $("#cabAvatar").outerHTML = avatarHtml(a, estadoDe(id)).replace('class="avatar ', 'id="cabAvatar" class="avatar ');
  $("#cabNome").textContent = a.nome;
  $("#app").classList.replace("mostra-lista", "mostra-conversa");
  history.replaceState(null, "", "#agente-" + id);
  desenharLista();
  msgs = await api(`/api/agentes/${id}/mensagens`);
  const caixa = $("#mensagens");
  caixa.innerHTML = "";
  if (trocou && !semMovimento()) { caixa.classList.remove("trocando"); void caixa.offsetWidth; caixa.classList.add("trocando"); }
  desenharMensagens({ rolar: true, animar: false });
  atualizarStatus();
  if (!celular()) $("#entrada").focus();
  if (cerebroAberto) { $("#cerebroAgente").value = String(id); carregarCerebro(); }
}
$("#btVoltar").onclick = () => { $("#app").classList.replace("mostra-conversa", "mostra-lista"); };

function atualizarStatus() {
  const a = ag(atual); if (!a) return;
  const f = fluxos.get(atual), s = $("#cabStatus");
  s.className = f ? "digitando" : "";
  s.textContent = f ? rotuloFluxo(f)
                    : `${a.coordenador ? "coordenador · " : ""}${a.n_memorias} ${a.n_memorias === 1 ? "memória" : "memórias"} no cérebro`;
  const bicho = $("#cabAvatar .bicho");
  if (bicho) { const e = estadoDe(atual); ["pensando", "falando", "consultando"].forEach(c => bicho.classList.toggle(c, c === e)); }
  const b = $("#btEnviar");
  b.classList.toggle("parar", !!f);
  b.setAttribute("aria-label", f ? "Parar" : "Enviar");
}

const pontos = rotulo => `<span class="pontos" aria-label="${esc(rotulo)}"><i></i><i></i><i></i></span><span class="pontos-rotulo">${esc(rotulo)}</span>`;

function htmlMensagem(m) {
  if (m.papel === "erro") return `<div class="msg erro" role="alert">${esc(m.texto)}</div>`;
  if (m.papel === "consulta") return htmlConsulta(m.extra?.emoji, m.extra?.nome, m.extra?.cor, m.texto, m.extra?.resposta, true, !m.extra?.ok);
  if (m.papel === "pedido") {
    const de = ag(m.de_agente);
    return `<div class="msg pedido"><div class="de">${esc(de?.emoji || "")} ${esc(de?.nome || "outro agente")} perguntou</div>${md(m.texto)}<span class="hora">${hora(m.criado)}</span></div>`;
  }
  if (m.papel === "user") return `<div class="msg user">${md(m.texto)}<span class="hora">${hora(m.criado)}</span></div>`;
  const usou = m.usou || [], aprendeu = m.aprendeu || [];
  const rodape = m.id ? `<div class="rodape-msg">
      ${usou.length ? `<button class="chip lembrou" data-lembrou="${m.id}" aria-expanded="false">${icone("cerebro")}lembrou ${usou.length}</button>` : ""}
      ${aprendeu.length ? `<button class="chip aprendeu" data-aprendeu="${m.id}" aria-expanded="false">${icone("brilho")}aprendeu ${aprendeu.length}</button>` : ""}
      <button class="aval ${m.avaliacao === 1 ? "marcado" : ""}" data-aval="1" data-msg="${m.id}" aria-pressed="${m.avaliacao === 1}" aria-label="Boa resposta" title="Boa resposta: reforça as memórias usadas">${icone("joia")}</button>
      <button class="aval ${m.avaliacao === -1 ? "marcado" : ""}" data-aval="-1" data-msg="${m.id}" aria-pressed="${m.avaliacao === -1}" aria-label="Resposta ruim" title="Resposta ruim: enfraquece as memórias usadas">${icone("ruim")}</button>
    </div><div class="lembrancas" id="lem${m.id}" hidden></div>` : "";
  return `<div class="msg agente">${md(m.texto)}<span class="hora">${hora(m.criado)}</span>${rodape}</div>`;
}
function htmlConsulta(emoji, nome, cor, pergunta, resposta, fim, erro) {
  const quem = ag(atual);
  const outro = agentes.find(x => x.nome === nome) || { id: 0, cor, emoji, forma: "" };
  const miniQuem = quem ? `<span class="mini">${Bichinhos.svg(quem, { mini: true, estado: fim ? "" : "consultando" })}</span>` : "";
  const miniOutro = `<span class="mini">${Bichinhos.svg(outro, { mini: true, estado: fim ? "" : resposta?.trim() ? "falando" : "pensando" })}</span>`;
  const corpo = erro ? `<div class="consulta-erro">${esc(resposta || "não respondeu")}</div>`
    : resposta?.trim() ? `<div class="consulta-resp ${fim ? "" : "cursor"}">${md(resposta)}</div>`
    : `<div class="consulta-resp">${pontos(nome + " está pensando")}</div>`;
  return `<div class="consulta ${fim ? "" : "ativa"}">
    <div class="consulta-topo"><span>${miniQuem}${esc(quem?.nome || "")}</span><span class="fio" aria-hidden="true"></span>
      <span style="color:${cor || "inherit"}">${miniOutro}${esc(nome || "?")}</span></div>
    <div class="consulta-perg">${md(pergunta)}</div>
    <details ${fim ? "" : "open"}><summary>${fim ? "Resposta de " + esc(nome) : "respondendo…"}</summary>${corpo}</details>
  </div>`;
}

// Renderização com chave: só o que é novo anima; o que só mudou de conteúdo é atualizado no lugar.
function itensDaConversa() {
  const itens = msgs.map((m, i) => ({ chave: m.id ? "m" + m.id : "t" + i, html: htmlMensagem(m) }));
  const f = fluxos.get(atual);
  if (f) {
    const lembrou = f.lembradas?.length
      ? `<div class="rodape-msg"><span class="chip lembrou novo">${icone("cerebro")}lembrou ${f.lembradas.length}</span></div>` : "";
    f.partes.forEach((p, i) => {
      const lem = i === 0 ? lembrou : "";
      if (p.tipo === "consulta") { itens.push({ chave: "c" + i, html: htmlConsulta(p.info.emoji, p.info.nome, p.info.cor, p.info.pergunta, p.texto, p.fim, p.erro) }); return; }
      const visivel = md(p.texto).replace(/<[^>]+>/g, "").trim();
      if (visivel) itens.push({ chave: "s" + i, html: `<div class="msg agente"><div class="cursor">${md(p.texto)}</div>${lem}</div>` });
      else if (i === f.partes.length - 1)
        itens.push({ chave: "s" + i, html: `<div class="msg agente">${pontos(p.ferramenta ? "usando " + p.ferramenta : "pensando")}${lem}</div>` });
    });
  }
  return itens;
}
function desenharMensagens({ rolar = false, animar = true } = {}) {
  const caixa = $("#mensagens");
  const noFim = caixa.scrollHeight - caixa.scrollTop - caixa.clientHeight < 120;
  const itens = itensDaConversa();
  const existentes = new Map([...caixa.children].map(el => [el.dataset.chave, el]));
  const usados = new Set();
  itens.forEach((it, i) => {
    let el = existentes.get(it.chave);
    if (!el) {
      const tmp = document.createElement("div"); tmp.innerHTML = it.html;
      el = tmp.firstElementChild; el.dataset.chave = it.chave; el.dataset.html = it.html;
      if (animar && !semMovimento()) el.classList.add("entra");
      ligarMensagem(el);
    } else if (el.dataset.html !== it.html) {
      const tmp = document.createElement("div"); tmp.innerHTML = it.html;
      const novo = tmp.firstElementChild;
      // mantém aberto/fechado o que o usuário expandiu
      const aberto = el.querySelector("details")?.open;
      el.className = novo.className; el.innerHTML = novo.innerHTML; el.dataset.html = it.html;
      if (aberto != null && el.querySelector("details") && novo.querySelector("details")?.hasAttribute("open") === false) el.querySelector("details").open = aberto;
      ligarMensagem(el);
    }
    usados.add(it.chave);
    if (caixa.children[i] !== el) caixa.insertBefore(el, caixa.children[i] || null);
  });
  [...caixa.children].forEach(el => { if (!usados.has(el.dataset.chave)) el.remove(); });
  if (rolar || noFim) caixa.scrollTo({ top: caixa.scrollHeight, behavior: rolar || semMovimento() ? "auto" : "smooth" });
}
function ligarMensagem(el) {
  el.querySelectorAll("[data-aval]").forEach(b => b.onclick = () => avaliar(+b.dataset.msg, +b.dataset.aval, b));
  el.querySelectorAll("[data-lembrou],[data-aprendeu]").forEach(b => b.onclick = () => {
    const mid = +(b.dataset.lembrou || b.dataset.aprendeu), m = msgs.find(x => x.id === mid);
    const tipo = b.dataset.lembrou ? "l" : "a", lista = tipo === "l" ? m.usou : m.aprendeu, alvo = el.querySelector("#lem" + mid);
    const abrirAgora = alvo.hidden || alvo.dataset.tipo !== tipo;
    alvo.hidden = !abrirAgora; alvo.dataset.tipo = tipo;
    el.querySelectorAll("[aria-expanded]").forEach(x => x.setAttribute("aria-expanded", "false"));
    b.setAttribute("aria-expanded", String(abrirAgora));
    alvo.innerHTML = lista.map(x => {
      const dono = x.agente_id && x.agente_id !== atual ? ` <small>(${esc(ag(x.agente_id)?.emoji || "")} ${esc(ag(x.agente_id)?.nome || "")})</small>` : "";
      return `<div>#${x.id} · ${esc(x.texto)}${dono}</div>`;
    }).join("");
  });
}
async function avaliar(mid, valor, botao) {
  const m = msgs.find(x => x.id === mid);
  const novo = m.avaliacao === valor ? 0 : valor;
  m.avaliacao = novo;
  desenharMensagens({ animar: false });
  if (novo && !semMovimento()) {
    const b = document.querySelector(`[data-chave="m${mid}"] [data-aval="${valor}"]`);
    b?.classList.add("pulou"); setTimeout(() => b?.classList.remove("pulou"), 560);
  }
  await api(`/api/mensagens/${mid}/avaliar`, { method: "POST", body: { valor: novo } });
  if (novo) avisar(novo === 1 ? "Memórias usadas foram reforçadas" : "Memórias usadas perderam força");
  if (cerebroAberto) carregarCerebro();
}

async function enviar(texto) {
  const id = atual;
  if (fluxos.has(id)) return;
  msgs.push({ papel: "user", texto, criado: new Date().toISOString() });
  fluxos.set(id, { lembradas: [], partes: [{ tipo: "agente", texto: "" }] });
  desenharMensagens({ rolar: true }); desenharLista(); atualizarStatus();
  let fimDados = null, quadro = 0;
  const redesenhar = () => {   // agrupa as atualizações do streaming num quadro só
    if (quadro) return;
    quadro = requestAnimationFrame(() => { quadro = 0; if (id === atual) { desenharMensagens(); atualizarStatus(); } desenharLista(); });
  };
  try {
    const r = await fetch(`/api/agentes/${id}/enviar`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ texto }) });
    if (!r.ok) { const e = await r.json(); throw new Error(e.erro || r.statusText); }
    const leitor = r.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await leitor.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const bloco = buf.slice(0, i); buf = buf.slice(i + 2);
        const tipo = /^event: (.+)$/m.exec(bloco)?.[1], dados = JSON.parse(/^data: (.+)$/m.exec(bloco)?.[1] || "{}");
        const f = fluxos.get(id), ult = f.partes[f.partes.length - 1];
        if (tipo === "inicio") f.lembradas = dados.lembradas;
        else if (tipo === "delta") { ult.texto += dados.texto; ult.ferramenta = null; }
        else if (tipo === "ferramenta") ult.ferramenta = dados.nome;
        else if (tipo === "consulta_inicio") f.partes.push({ tipo: "consulta", n: dados.n, info: dados, texto: "" });
        else if (tipo.startsWith("consulta_")) {
          // várias consultas correm em paralelo: cada evento diz de qual é (n)
          const c = f.partes.find(p => p.tipo === "consulta" && p.n === dados.n) || ult;
          if (tipo === "consulta_delta") c.texto += dados.texto;
          else if (tipo === "consulta_fim") { c.fim = true; if (dados.erro) { c.erro = true; c.texto = dados.erro; } else c.texto = dados.texto; }
        }
        else if (tipo === "rodada") f.partes.push({ tipo: "agente", texto: "" });
        else if (tipo === "fim") fimDados = dados;
        redesenhar();
      }
    }
  } catch (e) {
    fimDados = { erro: String(e.message || e) };
  }
  fluxos.delete(id);
  if (id !== atual) naoLidas.set(id, (naoLidas.get(id) || 0) + 1);
  await carregarAgentes();
  if (id === atual) {
    msgs = await api(`/api/agentes/${id}/mensagens`);
    if (fimDados?.erro && !fimDados.id) msgs.push({ papel: "erro", texto: fimDados.erro });
    // a resposta já estava na tela: troca as peças do streaming pelas definitivas sem animar de novo
    $("#mensagens").querySelectorAll("[data-chave^='s'],[data-chave^='c'],[data-chave^='t']").forEach(el => el.remove());
    desenharMensagens({ animar: false });
    const ultimo = $("#mensagens").lastElementChild;
    ultimo?.querySelectorAll(".chip.aprendeu").forEach(c => c.classList.add("novo"));
    if (fimDados?.aprendeu?.length) Bichinhos.comemorar($("#cabAvatar .bicho"));
    if (fimDados?.aprendeu?.length) avisar(`${ag(id).emoji} ${ag(id).nome} aprendeu ${fimDados.aprendeu.length} ${fimDados.aprendeu.length === 1 ? "coisa nova" : "coisas novas"}`);
    atualizarStatus();
    if (cerebroAberto) carregarCerebro();
  } else {
    avisar(`${ag(id)?.emoji || ""} ${ag(id)?.nome || "Agente"} respondeu`);
  }
}

$("#caixa").onsubmit = ev => {
  ev.preventDefault();
  if (fluxos.has(atual)) { api(`/api/agentes/${atual}/parar`, { method: "POST" }); return; }
  const t = $("#entrada").value.trim();
  if (!t) { $("#entrada").animate([{ transform: "translateX(0)" }, { transform: "translateX(-5px)" }, { transform: "translateX(5px)" }, { transform: "none" }], { duration: semMovimento() ? 1 : 260 }); return; }
  $("#entrada").value = ""; ajustarAltura();
  enviar(t);
};
const ajustarAltura = () => { const e = $("#entrada"); e.style.height = "auto"; e.style.height = Math.min(e.scrollHeight, 180) + "px"; };
$("#entrada").oninput = ajustarAltura;
$("#entrada").onkeydown = ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); $("#caixa").requestSubmit(); } };

// ---------------- modais com saída animada ----------------
function fecharDialogo(d, valor) {
  if (!d.open || d.classList.contains("fechando")) return;
  if (semMovimento()) return d.close(valor);
  d.classList.add("fechando");
  setTimeout(() => { d.classList.remove("fechando"); d.close(valor); }, 160);
}
document.querySelectorAll("dialog").forEach(d => {
  d.addEventListener("cancel", ev => { ev.preventDefault(); fecharDialogo(d, "cancelar"); });
  d.addEventListener("click", ev => { if (ev.target === d) fecharDialogo(d, "cancelar"); });   // clique fora fecha
});

// ---------------- criar / editar agente ----------------
let editando = null;
function abrirDialogoAgente(a) {
  editando = a;
  const f = $("#formAgente");
  $("#dlgAgenteTitulo").textContent = a ? `Ajustes de ${a.nome}` : "Novo agente";
  f.nome.value = a?.nome || ""; f.emoji.value = a?.emoji || "🤖"; f.cor.value = a?.cor || "#8b5cf6";
  f.personalidade.value = a?.personalidade || ""; f.modelo.value = a?.modelo || ""; f.ferramentas.checked = !!a?.ferramentas; f.coordenador.checked = !!a?.coordenador;
  f.forma.value = a ? Bichinhos.formaDe(a) : Bichinhos.LISTA[agentes.length % Bichinhos.LISTA.length];
  desenharFormas();
  $("#btApagarAgente").hidden = !a; $("#btLimparConversa").hidden = !a;
  $("#dlgAgente").returnValue = "";
  $("#dlgAgente").showModal();
  f.nome.focus();
}
function desenharFormas() {
  const f = $("#formAgente");
  const base = { id: editando?.id || 0, cor: f.cor.value, emoji: f.emoji.value.trim() };
  $("#formas").innerHTML = Bichinhos.LISTA.map(forma => `<button type="button" role="radio" aria-checked="${forma === f.forma.value}" data-forma="${forma}">
    <div class="avatar" style="--cor-bicho:${base.cor}">${Bichinhos.svg({ ...base, forma }, { mini: true })}</div>${Bichinhos.FORMAS[forma].nome}</button>`).join("");
  $("#formas").querySelectorAll("button").forEach(b => b.onclick = () => {
    f.forma.value = b.dataset.forma; desenharFormas();
    Bichinhos.comemorar($("#previaBicho .bicho"));
  });
  $("#previaBicho").outerHTML = avatarHtml({ ...base, forma: f.forma.value }).replace('class="avatar ', 'id="previaBicho" class="avatar ');
  $("#previaNome").textContent = f.nome.value.trim() || "Agente";
}
["cor", "emoji"].forEach(n => $("#formAgente")[n].addEventListener("input", desenharFormas));
$("#formAgente").nome.addEventListener("input", () => { $("#previaNome").textContent = $("#formAgente").nome.value.trim() || "Agente"; });
$("#btNovo").onclick = () => abrirDialogoAgente(null);
$("#btNovoVazio").onclick = () => abrirDialogoAgente(null);
$("#btEditar").onclick = () => abrirDialogoAgente(ag(atual));
$("#formAgente").onsubmit = ev => { ev.preventDefault(); if (ev.submitter?.value === "ok") salvarAgente(); else fecharDialogo($("#dlgAgente"), "cancelar"); };
async function salvarAgente() {
  const f = $("#formAgente");
  if (!f.nome.value.trim()) { f.nome.focus(); return; }
  const dados = { nome: f.nome.value.trim(), emoji: f.emoji.value.trim() || "🤖", cor: f.cor.value,
    personalidade: f.personalidade.value.trim(), modelo: f.modelo.value, ferramentas: f.ferramentas.checked, coordenador: f.coordenador.checked, forma: f.forma.value };
  const r = editando ? await api(`/api/agentes/${editando.id}`, { method: "PATCH", body: dados })
                     : await api("/api/agentes", { method: "POST", body: dados });
  fecharDialogo($("#dlgAgente"), "ok");
  await carregarAgentes(); abrir(r.id);
  avisar(editando ? "Agente atualizado" : `${dados.emoji} ${dados.nome} entrou no app`);
}
$("#btApagarAgente").onclick = async () => {
  if (!confirm(`Apagar ${editando.nome}, a conversa e todas as memórias dele? Não dá para desfazer.`)) return;
  await api(`/api/agentes/${editando.id}`, { method: "DELETE" });
  fecharDialogo($("#dlgAgente")); atual = null;
  $("#cabecalho").hidden = $("#caixa").hidden = true; $("#semConversa").hidden = false; $("#mensagens").innerHTML = "";
  $("#app").classList.replace("mostra-conversa", "mostra-lista");
  carregarAgentes();
};
$("#btLimparConversa").onclick = async () => {
  if (!confirm("Começar uma conversa nova? As mensagens somem, mas o cérebro (memórias) fica.")) return;
  await api(`/api/agentes/${editando.id}/mensagens`, { method: "DELETE" });
  fecharDialogo($("#dlgAgente")); abrir(editando.id); carregarAgentes();
};

// ---------------- cérebro ----------------
function preencherSeletorCerebro() {
  const s = $("#cerebroAgente"), v = s.value;
  s.innerHTML = `<option value="">Todos os agentes</option>` + agentes.map(a => `<option value="${a.id}">${esc(a.emoji)} ${esc(a.nome)}</option>`).join("");
  s.value = v;
}
function abrirCerebro(abrir) {
  const p = $("#cerebro");
  cerebroAberto = abrir;
  $("#btCerebro").classList.toggle("ligado", abrir);
  $("#btCerebro").setAttribute("aria-expanded", String(abrir));
  if (abrir) {
    p.classList.remove("saindo"); p.hidden = false;
    $("#cerebroAgente").value = atual ? String(atual) : "";
    carregarCerebro({ animar: true });
  } else if (!p.hidden) {
    if (semMovimento()) p.hidden = true;
    else { p.classList.add("saindo"); setTimeout(() => { if (!cerebroAberto) { p.hidden = true; p.classList.remove("saindo"); } }, 160); }
  }
  Grafo.ligar(abrir && abaCerebro === "grafo");
}
$("#btCerebro").onclick = () => abrirCerebro(!cerebroAberto);
$("#btFecharCerebro").onclick = () => abrirCerebro(false);
document.querySelectorAll(".abas button").forEach(b => b.onclick = () => {
  abaCerebro = b.dataset.aba;
  $(".abas").dataset.aba = abaCerebro;
  document.querySelectorAll(".abas button").forEach(x => { x.classList.toggle("ativa", x === b); x.setAttribute("aria-selected", String(x === b)); });
  $("#abaLista").hidden = abaCerebro !== "lista"; $("#abaGrafo").hidden = abaCerebro !== "grafo";
  Grafo.ligar(abaCerebro === "grafo"); carregarCerebro({ animar: true });
});
let atrasoBusca;
$("#cerebroBusca").oninput = () => { clearTimeout(atrasoBusca); atrasoBusca = setTimeout(() => carregarCerebro({ animar: true }), 200); };
$("#cerebroAgente").onchange = () => carregarCerebro({ animar: true });
$("#cerebroAntigas").onchange = () => carregarCerebro({ animar: true });

async function carregarCerebro({ animar = false } = {}) {
  const aid = $("#cerebroAgente").value, q = $("#cerebroBusca").value.trim();
  const mems = await api(`/api/memorias?agente=${aid}&q=${encodeURIComponent(q)}&antigas=${$("#cerebroAntigas").checked ? 1 : 0}`);
  const ativas = mems.filter(m => m.substituida_por == null);
  const usadas = ativas.filter(m => m.acessos > 0).length, compart = ativas.filter(m => m.compartilhada).length;
  const paradas = ativas.filter(m => m.dias == null || m.dias > 21).length;
  $("#cerebroResumo").innerHTML = `<span>${ativas.length} memórias</span><span>${usadas} já usadas</span><span>${compart} compartilhadas</span><span>${paradas} paradas</span>`;
  $("#abaLista").innerHTML = mems.length ? mems.map((m, i) => cartao(m, animar ? i : -1)).join("")
    : `<div class="vazio">${q ? "Nada encontrado." : "Nenhuma memória ainda. Converse com o agente: ele aprende sozinho. Ou crie uma no botão \"memória\"."}</div>`;
  ligarCartoes($("#abaLista"));
  if (abaCerebro === "grafo") Grafo.carregar(await api(`/api/grafo?agente=${aid}`));
}
function cartao(m, i = -1) {
  const cor = m.nota >= 60 ? "var(--sucesso)" : m.nota >= 45 ? "#EAB308" : "var(--perigo)";
  const dono = ag(m.agente_id);
  const anima = i >= 0 && i < 14 ? `entra" style="--i:${i}` : "";
  return `<div class="cartao ${m.substituida_por != null ? "antiga" : ""} ${memoriaFoco === m.id ? "destaque" : ""} ${anima}" data-mem="${m.id}">
    <div class="texto">${esc(m.texto)}</div>
    <div class="meta">
      <span>${esc(dono?.emoji || "")} ${esc(dono?.nome || "")}</span>
      ${m.tags ? `<span class="tag">#${esc(m.tags.split(",").map(t => t.trim()).filter(Boolean).join(" #"))}</span>` : ""}
      <span title="Quantas vezes o agente lembrou dela">lembrada ${m.acessos}×</span>
      <span>${diasTxt(m.dias)}</span>
      <span title="Nota pelas avaliações das respostas que a usaram">${m.likes} 👍 ${m.dislikes} 👎 <span class="nota"><i style="width:${m.nota}%;background:${cor}"></i></span></span>
      ${m.compartilhada ? `<span title="Os outros agentes também usam, com peso maior">compartilhada</span>` : ""}
      ${m.substituida_por > 0 ? `<span>trocada pela #${m.substituida_por}</span>` : m.substituida_por === -1 ? `<span>esquecida</span>` : ""}
      ${m.score ? `<span title="Pontuação da busca">pontuação ${m.score.toFixed(2)}</span>` : ""}
      <span class="acoes">
        ${m.substituida_por != null ? `<button data-acao="restaurar" aria-label="Restaurar" title="Restaurar">${icone("desfazer")}</button>` : `
        <button data-acao="editar" aria-label="Editar" title="Editar">${icone("lapis")}</button>
        <button data-acao="compartilhar" aria-label="${m.compartilhada ? "Deixar só deste agente" : "Compartilhar com todos"}" title="${m.compartilhada ? "Deixar só deste agente" : "Compartilhar com todos"}">${icone("link")}</button>`}
        <button data-acao="apagar" aria-label="Apagar" title="Apagar">${icone("lixo")}</button>
      </span>
    </div></div>`;
}
function ligarCartoes(raiz) {
  raiz.querySelectorAll("[data-acao]").forEach(b => b.onclick = async () => {
    const el = b.closest("[data-mem]"), id = +el.dataset.mem, acao = b.dataset.acao;
    if (acao === "apagar") {
      if (!confirm("Apagar esta memória de vez?")) return;
      if (!semMovimento()) await el.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(24px) scale(.96)" }],
        { duration: 180, easing: "cubic-bezier(.4,0,1,1)", fill: "forwards" }).finished;
      await api(`/api/memorias/${id}`, { method: "DELETE" });
      avisar("Memória apagada");
    }
    if (acao === "restaurar") await api(`/api/memorias/${id}`, { method: "PATCH", body: { restaurar: true } });
    if (acao === "compartilhar") {
      const ja = el.querySelector(".meta").textContent.includes("compartilhada");
      await api(`/api/memorias/${id}`, { method: "PATCH", body: { compartilhada: !ja } });
      avisar(ja ? "Agora só este agente usa" : "Compartilhada com todos os agentes");
    }
    if (acao === "editar") {
      const t = el.querySelector(".texto");
      if (t.isContentEditable) { await api(`/api/memorias/${id}`, { method: "PATCH", body: { texto: t.innerText.trim() } }); avisar("Memória salva"); }
      else { t.contentEditable = "true"; t.focus(); b.innerHTML = icone("salvar"); b.setAttribute("aria-label", "Salvar"); return; }
    }
    carregarCerebro(); carregarAgentes();
  });
}
$("#btNovaMemoria").onclick = async () => {
  const aid = +$("#cerebroAgente").value || atual;
  if (!aid) return avisar("Escolha um agente primeiro");
  const texto = prompt(`Nova memória para ${ag(aid).nome}:`);
  if (!texto?.trim()) return;
  const tags = prompt("Tags (separadas por vírgula, opcional):") || "";
  await api("/api/memorias", { method: "POST", body: { agente_id: aid, texto, tags } });
  carregarCerebro({ animar: true }); carregarAgentes();
};
Grafo.iniciar($("#tela"), n => {
  const info = $("#grafoInfo");
  if (!n) { info.innerHTML = ""; return; }
  if (n.tipo === "agente") { info.innerHTML = ""; $("#cerebroAgente").value = String(n.agente_id); carregarCerebro({ animar: true }); return; }
  info.innerHTML = cartao(n.mem, 0); ligarCartoes(info);
});

// ---------------- busca global (Ctrl+K) ----------------
function abrirBusca() { $("#dlgBusca").showModal(); $("#buscaGlobal").select(); }
$("#btBusca").onclick = abrirBusca;
$("#btFecharBusca").onclick = () => fecharDialogo($("#dlgBusca"));
addEventListener("keydown", ev => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") { ev.preventDefault(); abrirBusca(); }
});
let atrasoGlobal;
$("#buscaGlobal").oninput = () => { clearTimeout(atrasoGlobal); atrasoGlobal = setTimeout(buscarTudo, 200); };
async function buscarTudo() {
  const q = $("#buscaGlobal").value.trim();
  if (!q) { $("#buscaResultados").innerHTML = ""; return; }
  const r = await api(`/api/busca?q=${encodeURIComponent(q)}`);
  const marca = s => esc(s).replace(/\[\[/g, "<mark>").replace(/\]\]/g, "</mark>");
  let i = 0;
  $("#buscaResultados").innerHTML =
    `<h4>Memórias (${r.memorias.length})</h4>` + (r.memorias.map(m => `<div class="resultado" tabindex="0" style="--i:${i++}" data-ag="${m.agente_id}" data-memoria="${m.id}">${esc(m.texto)}<br><small>${esc(m.agente_emoji)} ${esc(m.agente_nome)} · pontuação ${m.score.toFixed(2)}</small></div>`).join("") || `<div class="vazio" style="padding:4px 12px">nada</div>`) +
    `<h4>Conversas (${r.mensagens.length})</h4>` + (r.mensagens.map(m => `<div class="resultado" tabindex="0" style="--i:${i++}" data-ag="${m.agente_id}">${m.papel === "user" ? "Você" : esc(m.agente_emoji + " " + m.agente_nome)}: ${marca(m.trecho)}<br><small>${esc(m.agente_nome)} · ${quando(m.criado)}</small></div>`).join("") || `<div class="vazio" style="padding:4px 12px">nada</div>`);
  document.querySelectorAll(".resultado").forEach(el => {
    const ir = async () => {
      fecharDialogo($("#dlgBusca"));
      await abrir(+el.dataset.ag);
      if (el.dataset.memoria) { memoriaFoco = +el.dataset.memoria; if (!cerebroAberto) abrirCerebro(true); else carregarCerebro(); }
    };
    el.onclick = ir;
    el.onkeydown = ev => { if (ev.key === "Enter") ir(); };
  });
}

// ---------------- tema ----------------
function aplicarIconeTema() {
  const escuro = document.documentElement.dataset.tema === "escuro";
  $("#btTema").innerHTML = icone(escuro ? "sol" : "lua");
  $("#btTema").setAttribute("aria-label", escuro ? "Usar tema claro" : "Usar tema escuro");
  document.querySelector('meta[name="theme-color"]').content = escuro ? "#0E0B1A" : "#FAF5FF";
}
$("#btTema").onclick = () => {
  const novo = document.documentElement.dataset.tema === "escuro" ? "claro" : "escuro";
  const trocar = () => { document.documentElement.dataset.tema = novo; localStorage.setItem("tema", novo); aplicarIconeTema(); };
  if (document.startViewTransition && !semMovimento()) document.startViewTransition(trocar); else trocar();
};
aplicarIconeTema();

// ---------------- app instalável ----------------
let pedidoInstalar = null;
addEventListener("beforeinstallprompt", ev => { ev.preventDefault(); pedidoInstalar = ev; $("#btInstalar").hidden = false; });
$("#btInstalar").onclick = async () => {
  if (!pedidoInstalar) return;
  pedidoInstalar.prompt();
  const { outcome } = await pedidoInstalar.userChoice;
  if (outcome === "accepted") { $("#btInstalar").hidden = true; avisar("App instalado"); }
  pedidoInstalar = null;
};
addEventListener("appinstalled", () => { $("#btInstalar").hidden = true; });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

addEventListener("resize", () => moverRealce());

// ---------------- início ----------------
(async () => {
  await carregarAgentes();
  const m = /^#agente-(\d+)$/.exec(location.hash);
  if (m && ag(+m[1])) abrir(+m[1]);
})();
setInterval(() => { if (!fluxos.size) carregarAgentes(); }, 15000);
