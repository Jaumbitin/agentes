"""Agentes — "WhatsApp de agentes" com cérebro local.

Rode:  python servidor.py      (abre http://127.0.0.1:8770 no navegador)
Cada agente responde usando o Claude Code do seu PC (sua assinatura). Precisa de `claude auth login` uma vez.
Teste sem gastar nada: defina AGENTES_FAKE=1 antes de rodar.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import banco

PORTA = int(os.environ.get("AGENTES_PORTA", "8770"))
WEB = Path(__file__).with_name("web")
FAKE = os.environ.get("AGENTES_FAKE") == "1" or "--fake" in sys.argv
rodando = {}          # agente_id -> processo do claude
ocupados = set()      # agentes no meio de uma resposta (inclui o tempo esperando uma consulta)
consultando = {}      # agente_id -> ids dos agentes que ele está consultando agora
cancelados = set()
MAX_CONSULTAS = 3     # consultas a outros agentes por mensagem do usuário
MAX_COORDENADOR = 8   # um coordenador delega mais (ex.: 4 tarefas, depois uma revisão)
trava = threading.Lock()

RX_MEMORIA = re.compile(r"<memoria\b([^>]*)>(.*?)</memoria>", re.S | re.I)
RX_ESQUECER = re.compile(r"<esquecer\s+id=\"?(\d+)\"?\s*/?>(?:\s*</esquecer>)?", re.I)
RX_PERGUNTAR = re.compile(r"<perguntar\s+agente=\"([^\"]+)\"\s*>(.*?)(?:</perguntar>|$)", re.S | re.I)
RX_ATRIB = re.compile(r'(\w+)\s*=\s*"([^"]*)"')


# ---------------- prompt do agente ----------------
def prompt_de_sistema(ag, lembradas, consultado_por=None, pode_perguntar=True):
    outros = [a for a in banco.listar_agentes() if a["id"] != ag["id"]]
    linhas_mem = []
    for m in lembradas:
        dono = "sua" if m["agente_id"] == ag["id"] else f"de {m['agente_emoji']} {m['agente_nome']}"
        aval = f" · 👍{m['likes']}" if m["likes"] else ""
        aval += f" · 👎{m['dislikes']}" if m["dislikes"] else ""
        linhas_mem.append(f"[#{m['id']} · {dono}{aval}] {m['texto']}")
    mem = "\n".join(linhas_mem) or "(nenhuma memória relevante ainda)"
    lista_outros = "\n".join(f"- {a['emoji']} {a['nome']}: {a['personalidade'][:140]}" for a in outros) or "(nenhum)"
    return f"""Você é {ag['emoji']} {ag['nome']}, um agente dentro do app "Agentes" (um WhatsApp de agentes de IA).
Personalidade e função: {ag['personalidade'] or 'assistente útil.'}

Fale sempre em português do Brasil, num tom de conversa de chat: direto, sem enrolação.

## Seu cérebro (memória de longo prazo)
O app buscou no banco local as memórias mais relevantes para a mensagem atual:
{mem}

Use essas memórias quando ajudarem. Memórias de outros agentes também valem: os cérebros são interligados.

Para APRENDER: no fim da resposta, se surgiu algo que vale lembrar em conversas futuras (preferência ou dado
do usuário, decisão tomada, fato de um projeto, lição de um erro), escreva um bloco por fato:
<memoria tags="palavra1,palavra2">fato curto, autocontido e específico</memoria>
- Acrescente compartilhar="sim" se for útil para todos os agentes (ex.: dados do usuário).
- Para CORRIGIR uma memória acima que ficou desatualizada: <memoria substitui="ID">versão nova</memoria>
- Para APAGAR uma memória errada: <esquecer id="ID"/>
- Não salve conversa fiada, nem o que já está lembrado acima. Na maioria das respostas, não salve nada.
Esses blocos ficam ocultos para o usuário; não comente sobre eles.

## Outros agentes do app
{lista_outros}
{bloco_conversa(ag, consultado_por, pode_perguntar and bool(outros))}"""


def bloco_conversa(ag, consultado_por, pode_perguntar):
    if consultado_por:
        return f"""
## Agora você está respondendo a outro agente
Quem está falando com você agora é {consultado_por['emoji']} {consultado_por['nome']}, outro agente do app, e não o
usuário. Ele está ajudando o usuário e precisa da sua especialidade. Pode ser uma pergunta ou uma TAREFA delegada:
se for tarefa, entregue o resultado pronto (o texto, o roteiro, o código), não um plano nem perguntas.
Responda direto e completo, como um colega de equipe. Não faça perguntas de volta e não use <perguntar>."""
    if not pode_perguntar:
        return ""
    if ag.get("coordenador"):
        return """
## Você é o COORDENADOR da equipe (isto funciona, é um recurso do app)
Os agentes listados acima são a sua equipe de especialistas. Seu trabalho é dividir o pedido do usuário e
DELEGAR cada parte para quem é especialista nela, depois juntar tudo numa entrega final.
Como delegar: escreva um bloco por tarefa, TODOS na mesma resposta (o app roda em paralelo):
<perguntar agente="Nome do agente">tarefa completa e autocontida: o que fazer, com todo o contexto, dados do
usuário e o formato de entrega esperado</perguntar>
e PARE a resposta depois dos blocos. Antes deles, diga em uma ou duas frases como dividiu o trabalho.
O app entrega as tarefas, o usuário vê os agentes trabalhando, e você recebe as respostas de todos.
Depois, com as respostas: monte a entrega final para o usuário (junte, corrija incoerências, complete o que
faltou). Se uma parte depende de outra (ex.: o script depende do roteiro pronto), você pode fazer uma segunda
rodada de delegação com o resultado da primeira.
REGRA PRINCIPAL: você NÃO faz o trabalho dos especialistas. Se o pedido envolve roteiro, texto criativo, código,
script ou qualquer coisa da área de alguém da equipe, essa parte VAI para ele, mesmo que você saiba fazer.
Nessa primeira resposta, escreva só a frase de divisão e os blocos <perguntar>; nada do conteúdo em si.
Quando um pedido tem partes de áreas diferentes, mande todas de uma vez (uma tarefa por especialista).
Se uma parte depende da outra, mande primeiro a de que a outra depende e, quando a resposta voltar, delegue a
segunda já com o resultado. Responda sozinho só conversa, perguntas rápidas ou o que for só da sua área.
Cada tarefa vai para UM agente; não mande a mesma coisa a dois.
Isto vale mesmo que antes nesta conversa você tenha feito tudo sozinho: agora você coordena."""
    return """
## Conversar com outros agentes (isto funciona, é um recurso do app)
Você PODE falar com os outros agentes listados acima. Não é uma ferramenta: o app lê sua resposta, entrega a
pergunta ao colega e devolve a resposta dele para você. Se antes nesta conversa você achou que não dava, agora dá.
Use quando o usuário pedir ("pede pro Dev…", "pergunta pro Geral…") ou quando a especialidade de outro agente
ajudar de verdade. Escreva, no lugar onde precisa da ajuda:
<perguntar agente="Nome do agente">pergunta completa e autocontida, com o contexto que ele precisa</perguntar>
e PARE a resposta ali. O app leva a pergunta, o usuário vê a conversa de vocês, e você recebe a resposta para
terminar. Antes do bloco, diga numa frase curta ao usuário que vai consultar o colega.
Pergunte só quando valer a pena; no máximo 2 perguntas por mensagem. Não pergunte o que você mesmo sabe."""


# ---------------- motor: Claude Code ----------------
def ambiente_limpo():
    """Tira variáveis de uma sessão do Claude Code que esteja rodando por fora (ex.: o app desktop)."""
    env = {k: v for k, v in os.environ.items()
           if not (k.upper().startswith("CLAUDE") or k.upper().startswith("ANTHROPIC"))}
    env["PYTHONIOENCODING"] = "utf-8"
    return env


def pasta_do_agente(aid):
    p = banco.PASTA_DADOS / "agentes" / str(aid)
    p.mkdir(parents=True, exist_ok=True)
    return p


def rodar_claude(ag, texto, sistema, retomar=True):
    """Gera eventos: ('delta', txt) … e no fim ('fim', {texto, sessao, custo, erro})."""
    if FAKE:
        yield from rodar_fake(ag, texto)
        return
    exe = shutil.which("claude")
    if not exe:
        yield ("fim", {"erro": "Não achei o comando `claude`. Instale o Claude Code."})
        return
    cmd = [exe, "-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
           "--append-system-prompt", sistema]
    # isola o agente: sem as integrações (MCP) do seu Claude Code, como outras conversas, terminal e navegador
    cmd += ["--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}']
    if ag.get("modelo"):
        cmd += ["--model", ag["modelo"]]
    if ag.get("ferramentas"):
        cmd += ["--permission-mode", "acceptEdits"]
    else:
        cmd += ["--disallowedTools", "Bash,Edit,Write,NotebookEdit"]
    # busca na web liberada para todos os agentes (só leitura: pesquisar e abrir páginas)
    cmd += ["--allowedTools", "WebSearch,WebFetch"]
    entrada = texto
    if retomar and ag.get("sessao_claude"):
        cmd += ["--resume", ag["sessao_claude"]]
        # Numa sessão retomada, o Claude Code mantém o prompt de sistema da PRIMEIRA conversa e ignora o novo.
        # Então as instruções atuais (memórias lembradas agora, equipe, papel) vão junto da mensagem.
        entrada = ("[Instruções atualizadas do app para esta mensagem. Valem mais que as do início da conversa.]\n"
                   f"{sistema}\n[Fim das instruções do app]\n\n{texto}")
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                            cwd=pasta_do_agente(ag["id"]), env=ambiente_limpo(),
                            encoding="utf-8", errors="replace",
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    with trava:
        rodando[ag["id"]] = proc
    try:
        proc.stdin.write(entrada)
        proc.stdin.close()
        final, sessao, custo, erro, recebeu = "", None, 0, None, False
        for linha in proc.stdout:
            try:
                d = json.loads(linha)
            except ValueError:
                continue
            t = d.get("type")
            if t == "stream_event":
                ev = d.get("event") or {}
                if ev.get("type") == "content_block_delta" and (ev.get("delta") or {}).get("type") == "text_delta":
                    recebeu = True
                    yield ("delta", ev["delta"]["text"])
                elif ev.get("type") == "content_block_start" and (ev.get("content_block") or {}).get("type") == "tool_use":
                    yield ("ferramenta", ev["content_block"].get("name", ""))
            elif t == "assistant" and recebeu:
                yield ("delta", "\n\n")   # separa blocos de texto entre usos de ferramenta
            elif t == "result":
                sessao, custo = d.get("session_id"), d.get("total_cost_usd") or 0
                final = d.get("result") or ""
                if d.get("is_error"):
                    erro = final or "erro no Claude Code"
        proc.wait()
        if not final and not erro and proc.returncode:
            erro = (proc.stderr.read() or "").strip()[-600:] or f"claude saiu com código {proc.returncode}"
        if erro and retomar and ag.get("sessao_claude") and "session" in erro.lower():
            # a conversa antiga sumiu: começa uma nova
            yield ("delta", "")
            yield from rodar_claude(ag, texto, sistema, retomar=False)
            return
        if erro and "login" in erro.lower():
            erro = "O Claude Code não está logado. Abra um terminal e rode:  claude auth login"
        yield ("fim", {"texto": final, "sessao": sessao, "custo": custo, "erro": erro})
    finally:
        with trava:
            rodando.pop(ag["id"], None)
        if proc.poll() is None:
            proc.kill()


def rodar_fake(ag, texto):
    """Motor de mentira para testar a interface sem gastar nada."""
    resp = (f"Oi! Sou o **{ag['nome']}** (modo teste). Você disse: _{texto[:80]}_\n\n"
            "Isto é uma resposta falsa para testar o app. Com o Claude logado eu respondo de verdade.")
    outros = [a for a in banco.listar_agentes() if a["id"] != ag["id"]]
    if texto.startswith("[Resposta"):
        resp = "Pronto, recebi a resposta do colega e juntei tudo aqui (modo teste)."
    elif ag.get("coordenador") and outros and not texto.startswith("[Mensagem de"):
        resp = "Dividi assim: cada especialista cuida da sua parte.\n" + "".join(
            f'<perguntar agente="{o["nome"]}">Tarefa: a parte de {o["nome"]} em: {texto[:80]}</perguntar>' for o in outros[:3])
    elif "consulte" in texto.lower() and outros:
        resp = (f"Vou perguntar ao {outros[0]['nome']}.\n"
                f'<perguntar agente="{outros[0]["nome"]}">O usuário pediu: {texto[:100]}. Pode ajudar?</perguntar>')
    if "lembra" in texto.lower() or "gosto" in texto.lower():
        resp += f'\n<memoria tags="teste,preferencia">O usuário disse: {texto[:120]}</memoria>'
    for i in range(0, len(resp), 6):
        time.sleep(0.02)
        yield ("delta", resp[i:i + 6])
    yield ("fim", {"texto": resp, "sessao": "fake", "custo": 0, "erro": None})


def contexto_recente(aid, menos_id, limite=12):
    """Sessão nova do Claude: passa as últimas mensagens deste chat (salvas no banco) para não perder o fio."""
    msgs = [m for m in banco.mensagens(aid, limite + 1) if m["id"] != menos_id][-limite:]
    if not msgs:
        return ""
    nomes = {a["id"]: f"{a['emoji']} {a['nome']}" for a in banco.listar_agentes()}
    linhas = []
    for m in msgs:
        if m["papel"] == "user":
            linhas.append(f"Usuário: {m['texto']}")
        elif m["papel"] == "agente":
            linhas.append(f"Você: {m['texto']}")
        elif m["papel"] == "pedido":
            linhas.append(f"{nomes.get(m['de_agente'], 'Outro agente')} (agente) te perguntou: {m['texto']}")
        elif m["papel"] == "consulta" and m.get("extra"):
            linhas.append(f"Você perguntou a {m['extra']['nome']}: {m['texto']}\n"
                          f"{m['extra']['nome']} respondeu: {m['extra'].get('resposta', '')}")
    historico = "\n\n".join(l[:3000] for l in linhas)
    return f"[Conversa anterior neste chat, para contexto]\n{historico}\n\n[Mensagem nova do usuário]\n"


def achar_agente(nome, menos_id):
    """Acha o agente pelo nome (sem acento/maiúscula), emoji ou começo do nome."""
    import unicodedata
    norm = lambda t: "".join(c for c in unicodedata.normalize("NFD", t.lower()) if unicodedata.category(c) != "Mn").strip()
    alvo = norm(nome).lstrip("@")
    ags = [a for a in banco.listar_agentes() if a["id"] != menos_id]
    for teste in (lambda a: norm(a["nome"]) == alvo, lambda a: a["emoji"] in nome,
                  lambda a: norm(a["nome"]).startswith(alvo) or alvo.startswith(norm(a["nome"]))):
        for a in ags:
            if teste(a):
                return a
    return None


def aprender(ag_id, texto, msg_id):
    """Tira os blocos <memoria>/<esquecer> da resposta e grava no cérebro."""
    novas = []
    for attrs, corpo in RX_MEMORIA.findall(texto):
        a = dict(RX_ATRIB.findall(attrs))
        corpo = corpo.strip()
        if not corpo:
            continue
        sub = a.get("substitui")
        novas.append(banco.nova_memoria(ag_id, corpo, a.get("tags", ""), a.get("compartilhar", "").lower() in ("sim", "true", "1"),
                                        msg_id, int(sub) if sub and sub.isdigit() else None))
    for mid in RX_ESQUECER.findall(texto):
        banco.esquecer(int(mid))
    limpo = RX_ESQUECER.sub("", RX_MEMORIA.sub("", texto)).strip()
    return limpo, novas


# ---------------- HTTP ----------------
class Manipulador(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, status=200):
        corpo = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(corpo)))
        self.end_headers()
        self.wfile.write(corpo)

    def _corpo(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1_000_000:
            raise ValueError("corpo grande demais")
        return json.loads(self.rfile.read(n) or b"{}") if n else {}

    def _seguro(self, mudanca):
        """Só aceita pedidos do próprio app aberto no seu computador.
        - Host precisa ser localhost/127.0.0.1 nesta porta: bloqueia ataque de DNS rebinding.
        - Origin, quando vem, precisa ser o próprio app: outro site aberto no navegador não manda nada.
        - Mudanças exigem JSON: um <form> de outro site não consegue mandar esse tipo sem permissão (CORS)."""
        hosts = {f"localhost:{PORTA}", f"127.0.0.1:{PORTA}"}
        ok = (self.headers.get("Host") or "") in hosts
        origem = self.headers.get("Origin")
        if origem and urlparse(origem).netloc not in hosts:
            ok = False
        if mudanca and "application/json" not in (self.headers.get("Content-Type") or "").lower():
            ok = False
        if not ok:
            self._json({"erro": "pedido recusado: só o próprio app pode usar a API"}, 403)
        return ok

    def _arquivo(self, caminho):
        tipos = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json; charset=utf-8"}
        p = (WEB / caminho).resolve()
        if WEB.resolve() not in p.parents or not p.is_file():
            return self._json({"erro": "não encontrado"}, 404)
        dados = p.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", tipos.get(p.suffix, "application/octet-stream"))
        self.send_header("Content-Length", str(len(dados)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(dados)

    def do_GET(self):
        if not self._seguro(False):
            return
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        partes = [p for p in u.path.split("/") if p]
        try:
            if not partes:
                return self._arquivo("index.html")
            if partes[0] != "api":
                return self._arquivo("/".join(partes))
            rota = partes[1:]
            if rota == ["agentes"]:
                return self._json({"agentes": banco.listar_agentes(), "fake": FAKE,
                                   "rodando": list(ocupados)})
            if len(rota) == 3 and rota[0] == "agentes" and rota[2] == "mensagens":
                return self._json(banco.mensagens(int(rota[1])))
            if rota == ["memorias"]:
                aid = int(q["agente"]) if q.get("agente") else None
                return self._json(banco.listar_memorias(aid, q.get("q", ""), q.get("antigas") == "1"))
            if rota == ["grafo"]:
                return self._json(banco.grafo(int(q["agente"]) if q.get("agente") else None))
            if rota == ["busca"]:
                return self._json(banco.busca_global(q.get("q", "")))
            return self._json({"erro": "rota desconhecida"}, 404)
        except Exception as e:
            return self._json({"erro": str(e)}, 500)

    def do_DELETE(self):
        if not self._seguro(True):
            return
        rota = [p for p in urlparse(self.path).path.split("/") if p][1:]
        if len(rota) == 2 and rota[0] == "agentes":
            banco.apagar_agente(int(rota[1]))
        elif len(rota) == 3 and rota[0] == "agentes" and rota[2] == "mensagens":
            banco.limpar_conversa(int(rota[1]))
        elif len(rota) == 2 and rota[0] == "memorias":
            banco.apagar_memoria(int(rota[1]))
        else:
            return self._json({"erro": "rota desconhecida"}, 404)
        self._json({"ok": True})

    def do_PATCH(self):
        if not self._seguro(True):
            return
        rota = [p for p in urlparse(self.path).path.split("/") if p][1:]
        dados = self._corpo()
        if len(rota) == 2 and rota[0] == "agentes":
            return self._json(banco.editar_agente(int(rota[1]), dados))
        if len(rota) == 2 and rota[0] == "memorias":
            banco.editar_memoria(int(rota[1]), dados)
            return self._json({"ok": True})
        self._json({"erro": "rota desconhecida"}, 404)

    def do_POST(self):
        if not self._seguro(True):
            return
        rota = [p for p in urlparse(self.path).path.split("/") if p][1:]
        dados = self._corpo()
        if rota == ["agentes"]:
            return self._json(banco.criar_agente(dados))
        if rota == ["memorias"]:
            mid = banco.nova_memoria(int(dados["agente_id"]), dados.get("texto", ""), dados.get("tags", ""),
                                     dados.get("compartilhada"))
            return self._json({"id": mid})
        if len(rota) == 3 and rota[0] == "mensagens" and rota[2] == "avaliar":
            banco.avaliar(int(rota[1]), dados.get("valor", 0))
            return self._json({"ok": True})
        if len(rota) == 3 and rota[0] == "agentes" and rota[2] == "parar":
            aid = int(rota[1])
            cancelados.add(aid)
            for alvo in (aid, *consultando.get(aid, ())):
                proc = rodando.get(alvo)
                if proc:
                    proc.kill()
            return self._json({"ok": True})
        if len(rota) == 3 and rota[0] == "agentes" and rota[2] == "enviar":
            return self._enviar(int(rota[1]), (dados.get("texto") or "").strip())
        self._json({"erro": "rota desconhecida"}, 404)

    def _enviar(self, aid, texto):
        ag = banco.agente(aid)
        if not ag or not texto:
            return self._json({"erro": "agente ou texto vazio"}, 400)
        with trava:
            if aid in ocupados:
                return self._json({"erro": "esse agente ainda está respondendo"}, 409)
            ocupados.add(aid)
            cancelados.discard(aid)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True

        trava_envio = threading.Lock()

        def enviar(tipo, dados):
            with trava_envio:
                _enviar(tipo, dados)

        def _enviar(tipo, dados):
            try:
                self.wfile.write(f"event: {tipo}\ndata: {json.dumps(dados, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.flush()
            except OSError:
                pass   # a aba fechou; o agente continua e a resposta fica salva

        try:
            self._conversar(ag, texto, enviar)
        finally:
            with trava:
                ocupados.discard(aid)
                consultando.pop(aid, None)

    def _rodada(self, ag, texto, sistema, enviar, prefixo=""):
        """Roda o agente uma vez, transmitindo o texto. Devolve (bruto, fim)."""
        acumulado, fim = "", {}
        for tipo, valor in rodar_claude(ag, texto, sistema):
            if tipo == "delta":
                acumulado += valor
                enviar(prefixo + "delta", {"texto": valor})
            elif tipo == "ferramenta":
                enviar(prefixo + "ferramenta", {"nome": valor})
            else:
                fim = valor
        if fim.get("sessao") and fim["sessao"] != "fake":
            banco.salvar_sessao(ag["id"], fim["sessao"])
        return (acumulado.strip() or fim.get("texto") or ""), fim

    def _salvar_resposta(self, ag, bruto, fim, lembradas):
        mid = banco.nova_mensagem(ag["id"], "agente", "", fim.get("custo") or 0)
        limpo, novas = aprender(ag["id"], bruto, mid)
        banco.con().execute("UPDATE mensagens SET texto = ? WHERE id = ?", (limpo or "(sem texto)", mid))
        banco.con().commit()
        banco.registrar_uso(lembradas, mid)
        return mid, limpo, novas

    def _conversar(self, ag, texto, enviar):
        aid = ag["id"]
        uid = banco.nova_mensagem(aid, "user", texto)
        lembradas = banco.lembrar_para(aid, texto)
        enviar("inicio", {"user_id": uid, "lembradas": [{"id": m["id"], "texto": m["texto"], "agente_id": m["agente_id"]} for m in lembradas]})
        entrada, consultas, ultimo, n = texto, 0, None, 0
        limite = MAX_COORDENADOR if ag.get("coordenador") else MAX_CONSULTAS
        if not ag.get("sessao_claude"):
            entrada = contexto_recente(aid, uid) + texto
        if ag.get("coordenador") and len(banco.listar_agentes()) > 1:
            # lembrete junto do pedido: o histórico antigo da sessão não pode vencer o papel de coordenador
            entrada = ("[Lembrete do app: você é o coordenador. Se este pedido tem partes da área dos especialistas, "
                       "não faça essas partes: delegue agora com blocos <perguntar>, todos nesta resposta.]\n\n" + entrada)
        while True:
            sistema = prompt_de_sistema(ag, lembradas, pode_perguntar=consultas < limite)
            bruto, fim = self._rodada(ag, entrada, sistema, enviar)
            if fim.get("erro") and not bruto.strip():
                mid = banco.nova_mensagem(aid, "erro", fim["erro"])
                return enviar("fim", {"id": mid, "erro": fim["erro"]})
            pedidos = RX_PERGUNTAR.findall(bruto) if consultas < limite else []
            antes = RX_PERGUNTAR.split(bruto)[0] if pedidos else bruto
            antes = RX_PERGUNTAR.sub("", antes)
            if antes.strip() or not pedidos:
                ultimo = self._salvar_resposta(ag, antes if pedidos else RX_PERGUNTAR.sub("", bruto), fim, lembradas)
            if not pedidos or aid in cancelados:
                break
            lote = [(n + i, nome.strip(), pergunta.strip()) for i, (nome, pergunta) in enumerate(pedidos[: limite - consultas])]
            consultas += len(lote)
            n += len(lote)
            respostas = self._consultar_varios(ag, lote, enviar)
            if aid in cancelados:
                break
            enviar("rodada", {})   # o agente volta a falar com o usuário num balão novo
            entrada = "\n\n".join(
                f"[Resposta de {r['emoji']} {r['nome']} à sua pergunta]\n{r['texto']}" if r["ok"]
                else f"[Não foi possível perguntar a {r['nome']}: {r['texto']}]" for r in respostas
            ) + "\n\n(O usuário já viu essa troca. Agora continue e termine sua resposta ao usuário usando isso.)"
        mid, limpo, novas = ultimo or (None, "", [])
        enviar("fim", {"id": mid, "texto": limpo, "aprendeu": novas})

    def _consultar_varios(self, de, lote, enviar_base):
        """Várias consultas ao mesmo tempo: cada agente consultado roda em paralelo; pedidos ao mesmo agente vão em fila."""
        alvos = [(k, achar_agente(nome, de["id"]), nome, pergunta) for k, nome, pergunta in lote]
        # anuncia todas de uma vez, para a interface mostrar os cartões já na ordem
        for k, para, nome, pergunta in alvos:
            info = {"n": k, "para": para and para["id"], "nome": para["nome"] if para else nome, "pergunta": pergunta}
            if para:
                info.update(emoji=para["emoji"], cor=para["cor"], forma=para.get("forma") or "")
            enviar_base("consulta_inicio", info)
        grupos = {}
        for item in alvos:
            grupos.setdefault(item[1]["id"] if item[1] else f"?{item[0]}", []).append(item)
        respostas = {}

        def trabalhar(itens):
            for k, para, nome, pergunta in itens:
                env = lambda tipo, dados, k=k: enviar_base(tipo, {**dados, "n": k})
                if de["id"] in cancelados:
                    env("consulta_fim", {"erro": "cancelado"})
                    respostas[k] = {"ok": False, "nome": nome, "emoji": "", "texto": "cancelado"}
                    continue
                respostas[k] = self._consultar(de, para, nome, pergunta, env)

        fios = [threading.Thread(target=trabalhar, args=(g,), daemon=True) for g in grupos.values()]
        for f in fios:
            f.start()
        for f in fios:
            f.join()
        # os cartões ficam salvos na ordem em que foram pedidos, não na ordem em que terminaram
        for k, para, nome, pergunta in alvos:
            r = respostas[k]
            if para:
                banco.nova_mensagem(de["id"], "consulta", pergunta, de_agente=de["id"],
                                    extra={"para": para["id"], "nome": para["nome"], "emoji": para["emoji"], "cor": para["cor"],
                                           "resposta": r["texto"], "ok": r["ok"]})
        return [respostas[k] for k, *_ in alvos]

    def _consultar(self, de, para, nome, pergunta, enviar):
        """Um agente pergunta a outro. A troca fica registrada nas duas conversas."""
        if not para:
            erro = f"não existe agente chamado {nome}"
            enviar("consulta_fim", {"erro": erro})
            return {"ok": False, "nome": nome, "emoji": "", "texto": erro}
        with trava:
            ocupado = para["id"] in ocupados
            if not ocupado:
                ocupados.add(para["id"])
            consultando.setdefault(de["id"], set()).add(para["id"])
        try:
            # na conversa do agente consultado aparece o pedido do colega
            banco.nova_mensagem(para["id"], "pedido", pergunta, de_agente=de["id"])
            lembradas = banco.lembrar_para(para["id"], pergunta)
            sistema = prompt_de_sistema(para, lembradas, consultado_por=de, pode_perguntar=False)
            alvo = para if not ocupado else {**para, "sessao_claude": None}   # ocupado: conversa paralela
            bruto, fim = self._rodada(alvo, f"[Mensagem de {de['emoji']} {de['nome']}, outro agente]\n{pergunta}",
                                      sistema, enviar, prefixo="consulta_")
            if fim.get("erro") and not bruto.strip():
                banco.nova_mensagem(para["id"], "erro", fim["erro"])
                enviar("consulta_fim", {"erro": fim["erro"]})
                resposta = {"ok": False, "texto": fim["erro"]}
            else:
                mid, limpo, _ = self._salvar_resposta(para, RX_PERGUNTAR.sub("", bruto), fim, lembradas)
                enviar("consulta_fim", {"texto": limpo, "id": mid})
                resposta = {"ok": True, "texto": limpo, "id": mid}
        finally:
            with trava:
                consultando.get(de["id"], set()).discard(para["id"])
                if not ocupado:
                    ocupados.discard(para["id"])
        return {**resposta, "nome": para["nome"], "emoji": para["emoji"]}


def main():
    if FAKE:
        banco.ARQUIVO = banco.PASTA_DADOS / "teste.db"   # o modo teste não mexe no cérebro de verdade
    banco.iniciar()
    ThreadingHTTPServer.allow_reuse_address = False   # no Windows, evita dois servidores na mesma porta
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", PORTA), Manipulador)
    except OSError:
        sys.exit(f"A porta {PORTA} já está em uso: o app provavelmente já está aberto em http://127.0.0.1:{PORTA}")
    url = f"http://127.0.0.1:{PORTA}"
    print(f"Agentes rodando em {url}" + ("  (modo teste, respostas falsas)" if FAKE else ""))
    print("Ctrl+C para parar.")
    if "--sem-navegador" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
