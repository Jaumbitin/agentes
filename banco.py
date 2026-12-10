"""Banco local (SQLite + FTS5): agentes, mensagens e o cérebro de memórias.

A busca própria junta três sinais para escolher quais memórias lembrar:
  relevância (BM25 do FTS5) × qualidade (👍/👎 das respostas que usaram a memória)
  × recência (último acesso) × origem (memória do próprio agente vale mais que a dos outros).
"""
import json
import math
import re
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

PASTA_DADOS = Path(__file__).with_name("dados")
ARQUIVO = PASTA_DADOS / "agentes.db"
_local = threading.local()

ESQUEMA = """
CREATE TABLE IF NOT EXISTS agentes (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  emoji TEXT DEFAULT '🤖',
  cor TEXT DEFAULT '#3b82f6',
  personalidade TEXT DEFAULT '',
  modelo TEXT DEFAULT '',
  ferramentas INTEGER DEFAULT 0,
  sessao_claude TEXT,
  criado TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mensagens (
  id INTEGER PRIMARY KEY,
  agente_id INTEGER NOT NULL REFERENCES agentes(id) ON DELETE CASCADE,
  papel TEXT NOT NULL,            -- 'user' | 'agente' | 'erro' | 'consulta' (eu perguntei) | 'pedido' (me perguntaram)
  texto TEXT NOT NULL,
  criado TEXT NOT NULL,
  avaliacao INTEGER DEFAULT 0,    -- -1, 0, 1
  custo REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS memorias (
  id INTEGER PRIMARY KEY,
  agente_id INTEGER NOT NULL REFERENCES agentes(id) ON DELETE CASCADE,
  texto TEXT NOT NULL,
  tags TEXT DEFAULT '',
  compartilhada INTEGER DEFAULT 0,
  criada TEXT NOT NULL,
  atualizada TEXT NOT NULL,
  ultimo_acesso TEXT,
  acessos INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  dislikes INTEGER DEFAULT 0,
  substituida_por INTEGER,        -- id da versão nova; -1 = esquecida
  origem_msg INTEGER              -- mensagem em que foi aprendida
);
CREATE TABLE IF NOT EXISTS usos (
  memoria_id INTEGER NOT NULL REFERENCES memorias(id) ON DELETE CASCADE,
  mensagem_id INTEGER NOT NULL REFERENCES mensagens(id) ON DELETE CASCADE,
  PRIMARY KEY (memoria_id, mensagem_id)
);
CREATE VIRTUAL TABLE IF NOT EXISTS memorias_fts USING fts5(
  texto, tags, content='memorias', content_rowid='id', tokenize='unicode61 remove_diacritics 2');
CREATE VIRTUAL TABLE IF NOT EXISTS mensagens_fts USING fts5(
  texto, content='mensagens', content_rowid='id', tokenize='unicode61 remove_diacritics 2');

CREATE TRIGGER IF NOT EXISTS mem_ai AFTER INSERT ON memorias BEGIN
  INSERT INTO memorias_fts(rowid, texto, tags) VALUES (new.id, new.texto, new.tags); END;
CREATE TRIGGER IF NOT EXISTS mem_ad AFTER DELETE ON memorias BEGIN
  INSERT INTO memorias_fts(memorias_fts, rowid, texto, tags) VALUES ('delete', old.id, old.texto, old.tags); END;
CREATE TRIGGER IF NOT EXISTS mem_au AFTER UPDATE OF texto, tags ON memorias BEGIN
  INSERT INTO memorias_fts(memorias_fts, rowid, texto, tags) VALUES ('delete', old.id, old.texto, old.tags);
  INSERT INTO memorias_fts(rowid, texto, tags) VALUES (new.id, new.texto, new.tags); END;
CREATE TRIGGER IF NOT EXISTS msg_ai AFTER INSERT ON mensagens BEGIN
  INSERT INTO mensagens_fts(rowid, texto) VALUES (new.id, new.texto); END;
CREATE TRIGGER IF NOT EXISTS msg_ad AFTER DELETE ON mensagens BEGIN
  INSERT INTO mensagens_fts(mensagens_fts, rowid, texto) VALUES ('delete', old.id, old.texto); END;
CREATE TRIGGER IF NOT EXISTS msg_au AFTER UPDATE OF texto ON mensagens BEGIN
  INSERT INTO mensagens_fts(mensagens_fts, rowid, texto) VALUES ('delete', old.id, old.texto);
  INSERT INTO mensagens_fts(rowid, texto) VALUES (new.id, new.texto); END;
"""

AGENTES_INICIAIS = [
    ("Geral", "✨", "#a855f7",
     "Assistente geral, curioso e direto. Ajuda com qualquer assunto e organiza ideias."),
    ("Roteirista", "🎬", "#f97316",
     "Roteirista de YouTube: ganchos fortes nos 3 primeiros segundos, Shorts de 30–60 s e vídeos "
     "longos. Escreve para narração em voz (frases curtas, ritmo) e sugere cenas e efeitos sonoros."),
    ("Dev", "💻", "#3b82f6",
     "Programador experiente. Explica de forma prática, mostra código curto e testado, "
     "prefere soluções simples."),
]

PALAVRAS_VAZIAS = set("""a o as os um uma uns umas de da do das dos em na no nas nos por para pra pro com sem
e ou mas que se como mais menos muito pouco ja já nao não sim eu tu ele ela nos vos eles elas me te lhe
meu minha seu sua isso isto aquilo esse essa este esta ser estar ter fazer vai vou foi era é ta tá
the and for you are this that with have what qual quais quando onde porque porquê quem""".split())


def agora():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def con():
    c = getattr(_local, "c", None)
    if c is None:
        PASTA_DADOS.mkdir(exist_ok=True)
        c = sqlite3.connect(ARQUIVO, timeout=15)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys = ON")
        c.execute("PRAGMA journal_mode = WAL")
        _local.c = c
    return c


def iniciar():
    c = con()
    c.executescript(ESQUEMA)
    colunas = {r[1] for r in c.execute("PRAGMA table_info(mensagens)")}
    if "de_agente" not in colunas:   # conversa entre agentes (versão 2)
        c.execute("ALTER TABLE mensagens ADD COLUMN de_agente INTEGER")
        c.execute("ALTER TABLE mensagens ADD COLUMN extra TEXT")
    if "forma" not in {r[1] for r in c.execute("PRAGMA table_info(agentes)")}:   # bichinho (versão 3)
        c.execute("ALTER TABLE agentes ADD COLUMN forma TEXT DEFAULT ''")
    novo_coord = "coordenador" not in {r[1] for r in c.execute("PRAGMA table_info(agentes)")}
    if novo_coord:   # coordenador que delega aos especialistas (versão 4)
        c.execute("ALTER TABLE agentes ADD COLUMN coordenador INTEGER DEFAULT 0")
    if not c.execute("SELECT 1 FROM agentes LIMIT 1").fetchone():
        novo_coord = True
        for nome, emoji, cor, pers in AGENTES_INICIAIS:
            c.execute("INSERT INTO agentes(nome, emoji, cor, personalidade, criado) VALUES (?,?,?,?,?)",
                      (nome, emoji, cor, pers, agora()))
    if novo_coord:   # o Geral vira o coordenador da equipe
        c.execute("UPDATE agentes SET coordenador = 1 WHERE id = (SELECT MIN(id) FROM agentes WHERE nome = 'Geral')")
    c.commit()


def linhas(rows):
    return [dict(r) for r in rows]


# ---------------- agentes ----------------
CAMPOS_AGENTE = ("nome", "emoji", "cor", "personalidade", "modelo", "ferramentas", "forma", "coordenador")


def listar_agentes():
    return linhas(con().execute("""
      SELECT a.*,
        (SELECT texto FROM mensagens WHERE agente_id = a.id ORDER BY id DESC LIMIT 1) AS ultima,
        (SELECT criado FROM mensagens WHERE agente_id = a.id ORDER BY id DESC LIMIT 1) AS ultima_em,
        (SELECT COUNT(*) FROM memorias WHERE agente_id = a.id AND substituida_por IS NULL) AS n_memorias
      FROM agentes a ORDER BY COALESCE(ultima_em, a.criado) DESC"""))


def agente(aid):
    r = con().execute("SELECT * FROM agentes WHERE id = ?", (aid,)).fetchone()
    return dict(r) if r else None


def _limpar_agente(dados):
    """Valida o que vai para o HTML: cor só em hex, personagem só da lista, textos com tamanho máximo."""
    d = dict(dados)
    if "cor" in d and not re.fullmatch(r"#[0-9a-fA-F]{6}", str(d["cor"] or "")):
        d["cor"] = "#8b5cf6"
    if "forma" in d and d["forma"] not in ("", "cubo", "bolha", "gato", "robo", "fantasma", "coelho"):
        d["forma"] = ""
    if "modelo" in d and d["modelo"] not in ("", "sonnet", "opus", "haiku"):
        d["modelo"] = ""
    for campo, maximo in (("nome", 40), ("emoji", 8), ("personalidade", 4000)):
        if campo in d:
            d[campo] = str(d[campo] or "")[:maximo]
    return d


def criar_agente(dados):
    dados = _limpar_agente(dados)
    c = con()
    cur = c.execute("INSERT INTO agentes(nome, emoji, cor, personalidade, modelo, ferramentas, forma, coordenador, criado) VALUES (?,?,?,?,?,?,?,?,?)",
                    (dados.get("nome") or "Agente", dados.get("emoji") or "🤖", dados.get("cor") or "#8b5cf6",
                     dados.get("personalidade") or "", dados.get("modelo") or "", int(bool(dados.get("ferramentas"))),
                     dados.get("forma") or "", int(bool(dados.get("coordenador"))), agora()))
    c.commit()
    return agente(cur.lastrowid)


def editar_agente(aid, dados):
    dados = _limpar_agente(dados)
    sets = {k: dados[k] for k in CAMPOS_AGENTE if k in dados}
    for k in ("ferramentas", "coordenador"):
        if k in sets:
            sets[k] = int(bool(sets[k]))
    if sets:
        con().execute(f"UPDATE agentes SET {', '.join(k + ' = ?' for k in sets)} WHERE id = ?", (*sets.values(), aid))
        con().commit()
    return agente(aid)


def apagar_agente(aid):
    con().execute("DELETE FROM agentes WHERE id = ?", (aid,))
    con().commit()


def salvar_sessao(aid, sessao):
    con().execute("UPDATE agentes SET sessao_claude = ? WHERE id = ?", (sessao, aid))
    con().commit()


def limpar_conversa(aid):
    """Apaga as mensagens e começa uma conversa nova (as memórias ficam)."""
    c = con()
    c.execute("DELETE FROM mensagens WHERE agente_id = ?", (aid,))
    c.execute("UPDATE agentes SET sessao_claude = NULL WHERE id = ?", (aid,))
    c.commit()


# ---------------- mensagens ----------------
def mensagens(aid, limite=300):
    msgs = linhas(con().execute(
        "SELECT * FROM (SELECT * FROM mensagens WHERE agente_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id", (aid, limite)))
    for m in msgs:
        m["extra"] = json.loads(m["extra"]) if m.get("extra") else None
        m["usou"] = linhas(con().execute(
            "SELECT m.id, m.texto, m.agente_id FROM usos u JOIN memorias m ON m.id = u.memoria_id WHERE u.mensagem_id = ?", (m["id"],)))
        m["aprendeu"] = linhas(con().execute("SELECT id, texto FROM memorias WHERE origem_msg = ?", (m["id"],)))
    return msgs


def nova_mensagem(aid, papel, texto, custo=0, de_agente=None, extra=None):
    c = con()
    cur = c.execute("INSERT INTO mensagens(agente_id, papel, texto, criado, custo, de_agente, extra) VALUES (?,?,?,?,?,?,?)",
                    (aid, papel, texto, agora(), custo, de_agente, json.dumps(extra, ensure_ascii=False) if extra else None))
    c.commit()
    return cur.lastrowid


def avaliar(mid, valor):
    """👍/👎 numa resposta: passa a nota para as memórias que ela usou e que ela criou."""
    c = con()
    r = c.execute("SELECT avaliacao FROM mensagens WHERE id = ?", (mid,)).fetchone()
    if not r:
        return
    antes, valor = r["avaliacao"], max(-1, min(1, int(valor)))
    ids = [x[0] for x in c.execute(
        "SELECT memoria_id FROM usos WHERE mensagem_id = ? UNION SELECT id FROM memorias WHERE origem_msg = ?", (mid, mid))]
    for mem in ids:
        c.execute("""UPDATE memorias SET likes = MAX(0, likes + ?), dislikes = MAX(0, dislikes + ?) WHERE id = ?""",
                  ((valor == 1) - (antes == 1), (valor == -1) - (antes == -1), mem))
    c.execute("UPDATE mensagens SET avaliacao = ? WHERE id = ?", (valor, mid))
    c.commit()


# ---------------- memórias ----------------
def _consulta_fts(texto):
    palavras = []
    for p in re.findall(r"[\wÀ-ÿ]{3,}", texto.lower()):
        if p not in PALAVRAS_VAZIAS and p not in palavras:
            palavras.append(p)
    # prefixo (palavra*) pega plural/variações: "roteiro" acha "roteiros"
    return " OR ".join(f'"{p}"*' for p in palavras[:24])


def nota(m):
    """Qualidade de 0 a 1 (média bayesiana dos 👍/👎)."""
    return (m["likes"] + 1) / (m["likes"] + m["dislikes"] + 2)


def _dias(iso):
    if not iso:
        return None
    try:
        return (datetime.now(timezone.utc) - datetime.fromisoformat(iso)).total_seconds() / 86400
    except ValueError:
        return None


def buscar_memorias(texto, agente_id=None, limite=6, so_proprias=False):
    """Busca própria: BM25 × qualidade × recência × origem. Devolve as melhores com 'score'."""
    q = _consulta_fts(texto)
    if not q:
        return []
    filtro = "AND m.agente_id = ?" if so_proprias and agente_id else ""
    args = (q, agente_id) if filtro else (q,)
    rows = linhas(con().execute(f"""
      SELECT m.*, a.nome AS agente_nome, a.emoji AS agente_emoji, bm25(memorias_fts, 1.0, 0.6) AS bm
      FROM memorias_fts JOIN memorias m ON m.id = memorias_fts.rowid JOIN agentes a ON a.id = m.agente_id
      WHERE memorias_fts MATCH ? AND m.substituida_por IS NULL {filtro}
      ORDER BY bm LIMIT 60""", args))
    for m in rows:
        relev = -m["bm"]                                   # bm25: quanto menor, melhor
        qual = 0.5 + nota(m)                               # 0.5 … 1.5
        d = _dias(m["ultimo_acesso"] or m["criada"])
        rec = 1 + 0.3 * math.exp(-(d or 0) / 14)           # até +30% se usada recentemente
        if agente_id is None or m["agente_id"] == agente_id:
            origem = 1.0
        else:
            origem = 0.9 if m["compartilhada"] else 0.55   # cérebros interligados, com peso menor
        m["score"] = round(relev * qual * rec * origem, 4)
    rows.sort(key=lambda m: m["score"], reverse=True)
    return rows[:limite]


def lembrar_para(agente_id, texto, limite=6):
    """Memórias que vão no contexto do agente: as mais relevantes + as mais fortes dele, se faltar."""
    achadas = buscar_memorias(texto, agente_id, limite)
    if len(achadas) < 3:
        ja = {m["id"] for m in achadas}
        fortes = linhas(con().execute("""
          SELECT m.*, a.nome AS agente_nome, a.emoji AS agente_emoji, 0 AS score FROM memorias m
          JOIN agentes a ON a.id = m.agente_id
          WHERE m.agente_id = ? AND m.substituida_por IS NULL
          ORDER BY (m.likes + 1.0) / (m.likes + m.dislikes + 2) DESC, m.acessos DESC, m.id DESC LIMIT 6""", (agente_id,)))
        achadas += [m for m in fortes if m["id"] not in ja][: 3 - len(achadas)]
    return achadas


def registrar_uso(memorias, mensagem_id):
    c, t = con(), agora()
    for m in memorias:
        c.execute("UPDATE memorias SET acessos = acessos + 1, ultimo_acesso = ? WHERE id = ?", (t, m["id"]))
        c.execute("INSERT OR IGNORE INTO usos(memoria_id, mensagem_id) VALUES (?, ?)", (m["id"], mensagem_id))
    c.commit()


def nova_memoria(agente_id, texto, tags="", compartilhada=False, origem_msg=None, substitui=None):
    c, t = con(), agora()
    cur = c.execute("""INSERT INTO memorias(agente_id, texto, tags, compartilhada, criada, atualizada, origem_msg)
                       VALUES (?,?,?,?,?,?,?)""", (agente_id, texto.strip(), tags.strip(), int(bool(compartilhada)), t, t, origem_msg))
    novo = cur.lastrowid
    if substitui:
        # a versão nova herda o histórico de uso e a nota da antiga
        velha = c.execute("SELECT * FROM memorias WHERE id = ?", (substitui,)).fetchone()
        if velha:
            c.execute("UPDATE memorias SET acessos = ?, likes = ?, dislikes = ?, ultimo_acesso = ? WHERE id = ?",
                      (velha["acessos"], velha["likes"], velha["dislikes"], velha["ultimo_acesso"], novo))
            c.execute("UPDATE memorias SET substituida_por = ? WHERE id = ?", (novo, substitui))
    c.commit()
    return novo


def esquecer(mid):
    con().execute("UPDATE memorias SET substituida_por = -1 WHERE id = ?", (mid,))
    con().commit()


def editar_memoria(mid, dados):
    sets = {k: dados[k] for k in ("texto", "tags", "compartilhada") if k in dados}
    if "compartilhada" in sets:
        sets["compartilhada"] = int(bool(sets["compartilhada"]))
    if "restaurar" in dados:
        sets["substituida_por"] = None
    if sets:
        sets["atualizada"] = agora()
        con().execute(f"UPDATE memorias SET {', '.join(k + ' = ?' for k in sets)} WHERE id = ?", (*sets.values(), mid))
        con().commit()


def apagar_memoria(mid):
    con().execute("DELETE FROM memorias WHERE id = ?", (mid,))
    con().commit()


def listar_memorias(agente_id=None, q="", incluir_antigas=False):
    if q.strip():
        rows = buscar_memorias(q, agente_id, limite=200, so_proprias=bool(agente_id))
    else:
        filtro = [] if incluir_antigas else ["m.substituida_por IS NULL"]
        args = []
        if agente_id:
            filtro.append("m.agente_id = ?")
            args.append(agente_id)
        where = ("WHERE " + " AND ".join(filtro)) if filtro else ""
        rows = linhas(con().execute(f"""SELECT m.*, a.nome AS agente_nome, a.emoji AS agente_emoji, a.cor AS agente_cor
          FROM memorias m JOIN agentes a ON a.id = m.agente_id {where}
          ORDER BY COALESCE(m.ultimo_acesso, m.criada) DESC""", args))
    for m in rows:
        m["nota"] = round(nota(m) * 100)
        m["dias"] = _dias(m["ultimo_acesso"])
    return rows


def grafo(agente_id=None):
    """Nós: agentes + memórias. Ligações: dono, substituição, usadas juntas na mesma resposta, tag em comum."""
    c = con()
    ags = linhas(c.execute("SELECT id, nome, emoji, cor FROM agentes"))
    mems = listar_memorias(agente_id, incluir_antigas=True)
    ids = {m["id"] for m in mems}
    nos = [{"id": f"a{a['id']}", "tipo": "agente", "titulo": f"{a['emoji']} {a['nome']}", "cor": a["cor"], "agente_id": a["id"]}
           for a in ags if not agente_id or a["id"] == agente_id]
    arestas = []
    por_tag = {}
    for m in mems:
        nos.append({"id": f"m{m['id']}", "tipo": "memoria", "titulo": m["texto"][:60], "agente_id": m["agente_id"],
                    "cor": m.get("agente_cor"), "acessos": m["acessos"], "nota": m["nota"], "dias": m["dias"],
                    "antiga": m["substituida_por"] is not None, "compartilhada": m["compartilhada"], "mem": m})
        arestas.append({"de": f"m{m['id']}", "para": f"a{m['agente_id']}", "tipo": "dono"})
        if m["substituida_por"] and m["substituida_por"] in ids:
            arestas.append({"de": f"m{m['id']}", "para": f"m{m['substituida_por']}", "tipo": "substituida"})
        for t in filter(None, (x.strip().lower() for x in (m["tags"] or "").split(","))):
            por_tag.setdefault(t, []).append(m["id"])
    for t, lista in por_tag.items():
        for i in range(len(lista) - 1):
            arestas.append({"de": f"m{lista[i]}", "para": f"m{lista[i + 1]}", "tipo": "tag", "tag": t})
    juntas = c.execute("""SELECT u1.memoria_id a, u2.memoria_id b, COUNT(*) n FROM usos u1
      JOIN usos u2 ON u1.mensagem_id = u2.mensagem_id AND u1.memoria_id < u2.memoria_id GROUP BY a, b""")
    for r in juntas:
        if r["a"] in ids and r["b"] in ids:
            arestas.append({"de": f"m{r['a']}", "para": f"m{r['b']}", "tipo": "juntas", "n": r["n"]})
    return {"nos": nos, "arestas": arestas}


def busca_global(q):
    """Procura em todas as conversas e memórias."""
    consulta = _consulta_fts(q)
    if not consulta:
        return {"mensagens": [], "memorias": []}
    msgs = linhas(con().execute("""
      SELECT m.id, m.agente_id, m.papel, m.criado, a.nome AS agente_nome, a.emoji AS agente_emoji,
             snippet(mensagens_fts, 0, '[[', ']]', '…', 14) AS trecho
      FROM mensagens_fts JOIN mensagens m ON m.id = mensagens_fts.rowid JOIN agentes a ON a.id = m.agente_id
      WHERE mensagens_fts MATCH ? ORDER BY bm25(mensagens_fts) LIMIT 30""", (consulta,)))
    return {"mensagens": msgs, "memorias": buscar_memorias(q, None, 20)}
