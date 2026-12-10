// Grafo do cérebro: simulação de forças simples em canvas (sem bibliotecas).
// Tamanho = quantas vezes a memória foi usada; transparência = há quanto tempo não é usada.
window.Grafo = (() => {
  let tela, ctx, nos = [], arestas = [], porId = new Map(), calor = 1, aoClicar = () => {};
  let cam = { x: 0, y: 0, z: 1 }, arrastado = null, movendo = null, sobre = null, selecionado = null, clique = null;
  let ativo = false;

  function iniciar(canvas, cb) {
    tela = canvas; ctx = tela.getContext("2d"); aoClicar = cb;
    tela.onmousedown = ev => {
      const n = noEm(ev.clientX, ev.clientY);
      clique = { x: ev.clientX, y: ev.clientY, n };
      if (n) arrastado = n; else movendo = { x: ev.clientX, y: ev.clientY, cx: cam.x, cy: cam.y };
    };
    addEventListener("mousemove", ev => {
      if (!ativo) return;
      if (arrastado) { const p = paraMundo(ev.clientX, ev.clientY); arrastado.x = p.x; arrastado.y = p.y; calor = Math.max(calor, .3); }
      else if (movendo) { cam.x = movendo.cx - (ev.clientX - movendo.x) / cam.z; cam.y = movendo.cy - (ev.clientY - movendo.y) / cam.z; }
      else if (ev.target === tela) { sobre = noEm(ev.clientX, ev.clientY); tela.style.cursor = sobre ? "pointer" : "grab"; }
    });
    addEventListener("mouseup", ev => {
      if (!ativo) return;
      if (clique && Math.hypot(ev.clientX - clique.x, ev.clientY - clique.y) < 4) { selecionado = clique.n; aoClicar(clique.n); }
      arrastado = movendo = clique = null;
    });
    tela.onwheel = ev => {
      ev.preventDefault();
      const a = paraMundo(ev.clientX, ev.clientY);
      cam.z = Math.min(5, Math.max(.2, cam.z * Math.exp(-ev.deltaY * .0015)));
      const b = paraMundo(ev.clientX, ev.clientY);
      cam.x += a.x - b.x; cam.y += a.y - b.y;
    };
    requestAnimationFrame(quadro);
  }

  function carregar(dados) {
    const antigos = new Map(nos.map(n => [n.id, n]));
    porId = new Map();
    nos = dados.nos.map(n => {
      const v = antigos.get(n.id);
      const o = { ...n, x: v ? v.x : (Math.random() - .5) * 300, y: v ? v.y : (Math.random() - .5) * 300, vx: 0, vy: 0, grau: 0 };
      porId.set(o.id, o); return o;
    });
    arestas = dados.arestas.filter(a => porId.has(a.de) && porId.has(a.para)).map(a => ({ ...a, a: porId.get(a.de), b: porId.get(a.para) }));
    arestas.forEach(e => { e.a.grau++; e.b.grau++; });
    nos.forEach(n => n.r = n.tipo === "agente" ? 14 : 4 + Math.sqrt(n.acessos || 0) * 2.4);
    calor = 1;
    for (let i = 0; i < 200; i++) passo();
  }

  function passo() {
    for (let i = 0; i < nos.length; i++) for (let j = i + 1; j < nos.length; j++) {
      const a = nos[i], b = nos[j];
      let dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy || 1;
      if (d2 > 160000) continue;
      const f = 1200 / d2 * calor, d = Math.sqrt(d2);
      dx /= d; dy /= d; a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
    }
    for (const e of arestas) {
      const alvo = e.tipo === "dono" ? 70 : e.tipo === "substituida" ? 30 : 55;
      const forca = e.tipo === "tag" || e.tipo === "juntas" ? .006 : .014;
      let dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.hypot(dx, dy) || 1;
      const f = (d - alvo) * forca * calor; dx /= d; dy /= d;
      e.a.vx += dx * f; e.a.vy += dy * f; e.b.vx -= dx * f; e.b.vy -= dy * f;
    }
    for (const n of nos) {
      n.vx -= n.x * .003 * calor; n.vy -= n.y * .003 * calor;
      if (n === arrastado) { n.vx = n.vy = 0; continue; }
      n.vx *= .8; n.vy *= .8; n.x += n.vx; n.y += n.vy;
    }
    calor = Math.max(calor * .995, .02);
  }

  const paraMundo = (mx, my) => { const r = tela.getBoundingClientRect();
    return { x: (mx - r.left - r.width / 2) / cam.z + cam.x, y: (my - r.top - r.height / 2) / cam.z + cam.y }; };
  function noEm(mx, my) {
    const p = paraMundo(mx, my); let m = null, md = Infinity;
    for (const n of nos) { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < n.r + 4 / cam.z && d < md) { md = d; m = n; } }
    return m;
  }

  function quadro() {
    requestAnimationFrame(quadro);
    if (!ativo || !tela.offsetParent) return;
    const r = tela.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (tela.width !== Math.round(r.width * dpr)) { tela.width = r.width * dpr; tela.height = r.height * dpr; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (calor > .02 || arrastado) passo();
    ctx.clearRect(0, 0, r.width, r.height);
    ctx.save(); ctx.translate(r.width / 2, r.height / 2); ctx.scale(cam.z, cam.z); ctx.translate(-cam.x, -cam.y);
    const foco = sobre || selecionado, viz = new Set(foco ? [foco] : []);
    if (foco) arestas.forEach(e => { if (e.a === foco) viz.add(e.b); if (e.b === foco) viz.add(e.a); });
    ctx.lineWidth = 1 / cam.z;
    for (const e of arestas) {
      const lig = foco && (e.a === foco || e.b === foco);
      ctx.strokeStyle = lig ? "rgba(255,255,255,.6)" : foco ? "rgba(140,150,165,.06)"
        : e.tipo === "juntas" ? "rgba(0,168,132,.45)" : e.tipo === "substituida" ? "rgba(255,180,80,.5)" : "rgba(140,150,165,.22)";
      if (e.tipo === "substituida") ctx.setLineDash([4 / cam.z, 3 / cam.z]); else ctx.setLineDash([]);
      ctx.beginPath(); ctx.moveTo(e.a.x, e.a.y); ctx.lineTo(e.b.x, e.b.y); ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const n of nos) {
      let alfa = 1;
      if (n.tipo === "memoria") {
        alfa = n.antiga ? .25 : n.dias == null ? .55 : n.dias <= 7 ? 1 : n.dias <= 21 ? .7 : .4;
      }
      if (foco && !viz.has(n)) alfa = .12;
      ctx.globalAlpha = alfa;
      ctx.fillStyle = n.cor || "#8696a0";
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx.fill();
      if (n.compartilhada) { ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5 / cam.z; ctx.stroke(); ctx.lineWidth = 1 / cam.z; }
      if (n === selecionado) { ctx.strokeStyle = "#00a884"; ctx.lineWidth = 3 / cam.z; ctx.stroke(); ctx.lineWidth = 1 / cam.z; }
      if (n.tipo === "agente" || viz.has(n)) {
        ctx.fillStyle = "#e9edef"; ctx.textAlign = "center";
        ctx.font = `${(n.tipo === "agente" ? 12 : 10.5) / Math.max(cam.z, .6)}px Segoe UI`;
        const t = n.titulo.length > 38 ? n.titulo.slice(0, 36) + "…" : n.titulo;
        ctx.fillText(t, n.x, n.y + n.r + 12 / Math.max(cam.z, .6));
      }
    }
    ctx.globalAlpha = 1; ctx.restore();
  }

  return { iniciar, carregar, ligar: v => { ativo = v; }, porId: id => porId.get(id) };
})();
