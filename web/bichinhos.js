// Bichinhos: cada agente vira um personagem em SVG, na cor dele.
// Estados (classe no contêiner .bicho): pensando, falando, consultando, feliz. Os olhos seguem o mouse.
window.Bichinhos = (() => {
  const FORMAS = {
    cubo:     { nome: "Cubinho" },
    bolha:    { nome: "Bolha" },
    gato:     { nome: "Gatinho" },
    robo:     { nome: "Robô" },
    fantasma: { nome: "Fantasminha" },
    coelho:   { nome: "Coelhinho" },
  };
  const LISTA = Object.keys(FORMAS);
  const formaDe = a => (a.forma && FORMAS[a.forma]) ? a.forma : LISTA[(a.id || 0) % LISTA.length];

  // clareia/escurece um hex
  function tom(hex, f) {
    const n = parseInt((hex || "#8b5cf6").slice(1, 7), 16);
    let r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    if (f >= 0) { r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
    else { r *= 1 + f; g *= 1 + f; b *= 1 + f; }
    return `rgb(${r | 0},${g | 0},${b | 0})`;
  }

  function corpo(forma, cor, escura, clara) {
    switch (forma) {
      case "cubo": return `
        <rect x="14" y="24" width="72" height="66" rx="20" fill="${cor}"/>
        <rect x="14" y="24" width="72" height="66" rx="20" fill="url(#brilho)" />
        <rect x="30" y="68" width="40" height="16" rx="8" fill="${clara}" opacity=".45"/>`;
      case "bolha": return `
        <path d="M50 18c22 0 38 18 38 40 0 20-16 34-38 34S12 78 12 58c0-22 16-40 38-40Z" fill="${cor}"/>
        <path d="M50 18c22 0 38 18 38 40 0 20-16 34-38 34S12 78 12 58c0-22 16-40 38-40Z" fill="url(#brilho)"/>
        <circle cx="50" cy="14" r="5" fill="${cor}" class="topete"/>`;
      case "gato": return `
        <path d="M20 40 24 10l22 18Z" fill="${escura}"/><path d="M80 40 76 10 54 28Z" fill="${escura}"/>
        <path d="M25 33 27 18l10 9Z" fill="#ffb3c7"/><path d="M75 33 73 18l-10 9Z" fill="#ffb3c7"/>
        <ellipse cx="50" cy="58" rx="38" ry="34" fill="${cor}"/>
        <ellipse cx="50" cy="58" rx="38" ry="34" fill="url(#brilho)"/>
        <path d="M14 62h12M14 68l12-2M86 62H74M86 68l-12-2" stroke="${escura}" stroke-width="2" stroke-linecap="round"/>`;
      case "robo": return `
        <line x1="50" y1="22" x2="50" y2="8" stroke="${escura}" stroke-width="3" stroke-linecap="round"/>
        <circle cx="50" cy="7" r="5" fill="#F472B6" class="antena"/>
        <rect x="8" y="48" width="8" height="18" rx="3" fill="${escura}"/><rect x="84" y="48" width="8" height="18" rx="3" fill="${escura}"/>
        <rect x="14" y="22" width="72" height="68" rx="12" fill="${cor}"/>
        <rect x="14" y="22" width="72" height="68" rx="12" fill="url(#brilho)"/>
        <rect x="24" y="36" width="52" height="34" rx="9" fill="${escura}" opacity=".55"/>`;
      case "fantasma": return `
        <path d="M14 56c0-22 16-38 36-38s36 16 36 38v34l-9-7-9 7-9-7-9 7-9-7-9 7-9-7-9 7Z" fill="${cor}" class="saia"/>
        <path d="M14 56c0-22 16-38 36-38s36 16 36 38v34l-9-7-9 7-9-7-9 7-9-7-9 7-9-7-9 7Z" fill="url(#brilho)"/>`;
      case "coelho": return `
        <g class="orelhas"><rect x="27" y="0" width="14" height="40" rx="7" fill="${cor}" transform="rotate(-10 34 40)"/>
        <rect x="31" y="6" width="6" height="28" rx="3" fill="#ffb3c7" transform="rotate(-10 34 40)"/>
        <rect x="59" y="0" width="14" height="40" rx="7" fill="${cor}" transform="rotate(10 66 40)"/>
        <rect x="63" y="6" width="6" height="28" rx="3" fill="#ffb3c7" transform="rotate(10 66 40)"/></g>
        <ellipse cx="50" cy="62" rx="36" ry="30" fill="${cor}"/>
        <ellipse cx="50" cy="62" rx="36" ry="30" fill="url(#brilho)"/>`;
    }
    return "";
  }

  let seq = 0;
  // devolve o HTML do personagem; "mini" tira detalhes para tamanhos pequenos
  function svg(a, { mini = false, estado = "" } = {}) {
    const forma = formaDe(a), cor = a.cor || "#8b5cf6";
    const escura = tom(cor, -0.35), clara = tom(cor, 0.55);
    const id = "b" + (++seq);
    const robo = forma === "robo";
    const yOlho = forma === "coelho" ? 58 : forma === "fantasma" ? 52 : robo ? 52 : 54;
    const olhoBranco = robo ? "#E0F2FE" : "#fff";
    const pupila = robo ? "#0EA5E9" : "#1E1B2E";
    const atraso = ((a.id || 1) * 1.37) % 4;
    return `<span class="bicho forma-${forma} ${estado}" style="--atraso:-${atraso.toFixed(2)}s" aria-hidden="true">
      <svg viewBox="-6 -6 112 112" class="bicho-svg">
        <defs><radialGradient id="brilho" cx=".3" cy=".25" r=".8">
          <stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/>
          <stop offset="1" stop-color="#000" stop-opacity=".18"/></radialGradient></defs>
        <ellipse cx="50" cy="96" rx="26" ry="4" class="sombra-bicho" fill="#000" opacity=".22"/>
        <g class="corpo-g">
          ${corpo(forma, cor, escura, clara).replaceAll('url(#brilho)', `url(#${id})`)}
          <g class="rosto">
            <g class="olhos">
              <ellipse cx="37" cy="${yOlho}" rx="${robo ? 8 : 9}" ry="${robo ? 8 : 10}" fill="${olhoBranco}"/>
              <ellipse cx="63" cy="${yOlho}" rx="${robo ? 8 : 9}" ry="${robo ? 8 : 10}" fill="${olhoBranco}"/>
              <g class="pupilas">
                <circle cx="37" cy="${yOlho + 1}" r="${robo ? 4 : 5}" fill="${pupila}"/><circle cx="63" cy="${yOlho + 1}" r="${robo ? 4 : 5}" fill="${pupila}"/>
                ${mini ? "" : `<circle cx="39" cy="${yOlho - 2}" r="1.8" fill="#fff"/><circle cx="65" cy="${yOlho - 2}" r="1.8" fill="#fff"/>`}
              </g>
            </g>
            <g class="olhos-felizes" fill="none" stroke="${robo ? "#E0F2FE" : "#1E1B2E"}" stroke-width="3.5" stroke-linecap="round">
              <path d="M30 ${yOlho + 2}q7-9 14 0"/><path d="M56 ${yOlho + 2}q7-9 14 0"/>
            </g>
            ${mini || robo ? "" : `<ellipse cx="26" cy="${yOlho + 13}" rx="6" ry="3.5" fill="#FB7185" opacity=".45"/><ellipse cx="74" cy="${yOlho + 13}" rx="6" ry="3.5" fill="#FB7185" opacity=".45"/>`}
            <path class="sorriso" d="M43 ${yOlho + 14}q7 6 14 0" fill="none" stroke="${robo ? "#E0F2FE" : "#1E1B2E"}" stroke-width="3" stroke-linecap="round"/>
            <ellipse class="boca" cx="50" cy="${yOlho + 16}" rx="5" ry="4.5" fill="${robo ? "#E0F2FE" : "#3B0A1F"}"/>
          </g>
        </g>
        <g class="pensamento"><circle cx="86" cy="18" r="3"/><circle cx="94" cy="9" r="4.5"/><circle cx="104" cy="-2" r="6"/></g>
        ${mini ? "" : `<g class="brilhos"><path d="M8 10l2 5 5 2-5 2-2 5-2-5-5-2 5-2Z"/><path d="M92 40l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5Z"/></g>`}
      </svg>
    </span>`;
  }

  // olhos seguem o mouse (um quadro por vez)
  let pedido = 0, mx = -1, my = -1;
  addEventListener("pointermove", ev => {
    mx = ev.clientX; my = ev.clientY;
    if (pedido) return;
    pedido = requestAnimationFrame(() => {
      pedido = 0;
      document.querySelectorAll(".bicho").forEach(b => {
        const r = b.getBoundingClientRect();
        if (!r.width) return;
        const dx = mx - (r.left + r.width / 2), dy = my - (r.top + r.height / 2);
        const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 220);
        b.style.setProperty("--ox", (dx / d * k).toFixed(2));
        b.style.setProperty("--oy", (dy / d * k).toFixed(2));
      });
    });
  }, { passive: true });

  // pulinho de alegria (ex.: quando aprende algo)
  function comemorar(el) {
    if (!el) return;
    el.classList.remove("feliz"); void el.offsetWidth; el.classList.add("feliz");
    setTimeout(() => el.classList.remove("feliz"), 1400);
  }

  return { svg, FORMAS, LISTA, formaDe, comemorar };
})();
