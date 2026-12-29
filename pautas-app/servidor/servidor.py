"""Servidor do Pautas: entrega o app, guarda as reuniões, transcreve os áudios e gera a pauta.

Um processo só, para uma pessoa. O HTTPS vem do proxy na frente (Caddy).
"""
import hashlib
import hmac
import json
import os
import re
import shutil
import sqlite3
import sys
import threading
import time
import traceback
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import pauta

AQUI = os.path.dirname(os.path.abspath(__file__))
WEB = os.environ.get("PASTA_WEB") or os.path.join(AQUI, "..", "web")
DADOS = os.environ.get("PASTA_DADOS") or "/dados"
MODELOS = os.environ.get("PASTA_MODELOS") or "/modelos"
AUDIOS = os.path.join(DADOS, "audios")
SENHA = os.environ.get("APP_SENHA") or ""
SEGREDO = (os.environ.get("SESSAO_SEGREDO") or "").encode()
VALIDADE = 180 * 86400
MAX_DOC = 5 * 1024 * 1024
MAX_PEDACO = 16 * 1024 * 1024
MAX_AUDIO = 1024 * 1024 * 1024
LIVRE_MINIMO = 3 * 1024 * 1024 * 1024  # o disco é dividido com outros sites
ABANDONADO = 2 * 86400
AO_VIVO_CADA = int(os.environ.get("AO_VIVO_CADA") or 50)  # segundos entre uma descrição e outra
AO_VIVO_ATE = 900  # gravação que chega mais tarde que isto não é mais ao vivo

TIPOS = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".webmanifest": "application/manifest+json", ".png": "image/png"}
SEGURANCA = {
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "microphone=(self), camera=(), geolocation=()",
}

trava = threading.RLock()
tem_trabalho = threading.Event()


def dizer(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)


# ---------- banco ----------
def abrir_banco():
    os.makedirs(AUDIOS, exist_ok=True)
    b = sqlite3.connect(os.path.join(DADOS, "pautas.db"), check_same_thread=False, isolation_level=None)
    b.row_factory = sqlite3.Row
    b.executescript("""
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        CREATE TABLE IF NOT EXISTS reunioes (id TEXT PRIMARY KEY, doc TEXT, atualizado INTEGER NOT NULL, apagada INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS partes (
            reuniao TEXT NOT NULL, n INTEGER NOT NULL, tipo TEXT NOT NULL, inicio INTEGER NOT NULL,
            estado TEXT NOT NULL, tamanho INTEGER NOT NULL DEFAULT 0, duracao REAL, trechos TEXT, erro TEXT,
            mexida INTEGER NOT NULL, PRIMARY KEY (reuniao, n));
        CREATE TABLE IF NOT EXISTS pautas (reuniao TEXT PRIMARY KEY, estado TEXT NOT NULL, espera TEXT, resultado TEXT, erro TEXT, em INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS aovivo (reuniao TEXT PRIMARY KEY, resultado TEXT, vistas TEXT NOT NULL, erro TEXT, em INTEGER NOT NULL);
    """)
    # O que estava no meio quando o servidor parou volta para a fila.
    b.execute("UPDATE partes SET estado = 'fila' WHERE estado = 'transcrevendo'")
    b.execute("UPDATE pautas SET estado = 'aguardando' WHERE estado = 'gerando'")
    return b


banco = None


def ler(sql, *v):
    with trava:
        return banco.execute(sql, v).fetchall()


def gravar(sql, *v):
    with trava:
        return banco.execute(sql, v).rowcount


def agora():
    return int(time.time() * 1000)


def arquivo_de(reuniao, n):
    return os.path.join(AUDIOS, f"{reuniao}-{n}")


def apagar_audio(reuniao, n):
    try:
        os.remove(arquivo_de(reuniao, n))
    except FileNotFoundError:
        pass


def situacao(reuniao):
    partes = [
        {"n": p["n"], "tipo": p["tipo"], "inicio": p["inicio"], "estado": p["estado"], "tamanho": p["tamanho"],
         "duracao": p["duracao"], "erro": p["erro"], "trechos": json.loads(p["trechos"] or "[]")}
        for p in ler("SELECT * FROM partes WHERE reuniao = ? ORDER BY inicio, n", reuniao)
    ]
    g = ler("SELECT * FROM pautas WHERE reuniao = ?", reuniao)
    feita = g and {"estado": g[0]["estado"], "erro": g[0]["erro"], "em": g[0]["em"],
                   "resultado": json.loads(g[0]["resultado"]) if g[0]["resultado"] else None}
    v = ler("SELECT * FROM aovivo WHERE reuniao = ?", reuniao)
    vivo = v and {"erro": v[0]["erro"], "em": v[0]["em"], **json.loads(v[0]["resultado"] or "{}")}
    return {"partes": partes, "pauta": feita or None, "aovivo": vivo or None}


# ---------- trabalho em segundo plano ----------
def transcrever_proxima(transcritor):
    fila = ler("SELECT * FROM partes WHERE estado = 'fila' ORDER BY mexida LIMIT 1")
    if not fila:
        return False
    p, onde = fila[0], "reuniao = ? AND n = ?"
    chave = (p["reuniao"], p["n"])
    gravar(f"UPDATE partes SET estado = 'transcrevendo' WHERE {onde}", *chave)
    comeco = time.time()
    try:
        duracao, trechos = transcritor.transcrever(arquivo_de(*chave))
    except Exception as e:
        dizer("não transcreveu", chave, repr(e))
        # O áudio fica guardado: dá para tentar de novo.
        gravar(f"UPDATE partes SET estado = 'erro', erro = ?, mexida = ? WHERE {onde}",
               "Não consegui ler este áudio.", agora(), *chave)
        return True
    gravar(f"UPDATE partes SET estado = 'pronta', erro = NULL, duracao = ?, trechos = ?, mexida = ? WHERE {onde}",
           duracao, json.dumps(trechos, ensure_ascii=False), agora(), *chave)
    apagar_audio(*chave)  # o original continua no aparelho
    dizer("transcrita", chave, f"{duracao:.0f}s de áudio em {time.time() - comeco:.0f}s")
    return True


def gerar_proxima():
    for g in ler("SELECT * FROM pautas WHERE estado = 'aguardando' ORDER BY em"):
        partes = {p["n"]: p for p in ler("SELECT * FROM partes WHERE reuniao = ? ORDER BY inicio, n", g["reuniao"])}
        faltam = [n for n in json.loads(g["espera"] or "[]") if n not in partes]
        if faltam or any(p["estado"] in ("recebendo", "fila", "transcrevendo") for p in partes.values()):
            continue
        r = ler("SELECT doc FROM reunioes WHERE id = ? AND apagada = 0", g["reuniao"])
        gravar("UPDATE pautas SET estado = 'gerando' WHERE reuniao = ?", g["reuniao"])
        try:
            if not r:
                raise pauta.Falha("Esta reunião não está no servidor.")
            feito = json.dumps(pauta.gerar(json.loads(r[0]["doc"]), list(partes.values())), ensure_ascii=False)
            gravar("UPDATE pautas SET estado = 'pronta', resultado = ?, erro = NULL, em = ? WHERE reuniao = ?", feito, agora(), g["reuniao"])
        except Exception as e:
            if not isinstance(e, pauta.Falha):
                traceback.print_exc()
            msg = str(e) if isinstance(e, pauta.Falha) else "Não consegui gerar a pauta. Tente de novo."
            gravar("UPDATE pautas SET estado = 'erro', erro = ?, em = ? WHERE reuniao = ?", msg, agora(), g["reuniao"])
        return True
    return False


def acompanhar_proxima():
    """Descreve a reunião que está sendo gravada agora, a cada trecho transcrito. Se falhar, a gravação e a pauta seguem iguais."""
    for r in ler("SELECT DISTINCT reuniao FROM partes WHERE tipo = 'gravacao' AND estado = 'pronta' AND inicio > ?", agora() - AO_VIVO_ATE * 1000):
        rid = r["reuniao"]
        partes = ler("SELECT * FROM partes WHERE reuniao = ? AND estado = 'pronta' ORDER BY inicio, n", rid)
        g = ler("SELECT estado, em FROM pautas WHERE reuniao = ?", rid)
        # A reunião acabou: daqui em diante quem fala é a pauta. Se a gravação continuar depois, a descrição volta.
        if g and (g[0]["estado"] in ("aguardando", "gerando") or g[0]["em"] > partes[-1]["inicio"]):
            continue
        v = ler("SELECT * FROM aovivo WHERE reuniao = ?", rid)
        vistas = json.loads(v[0]["vistas"]) if v else []
        antes = json.loads(v[0]["resultado"] or "null") if v else None
        antes = antes or {"agora": "", "linhas": [], "demandas": []}
        if v and agora() - v[0]["em"] < (300 if v[0]["erro"] else AO_VIVO_CADA) * 1000:
            continue
        falas = lambda p: [(p["inicio"] + t["s"] * 1000, t["texto"]) for t in json.loads(p["trechos"] or "[]")]
        novas = [x for p in partes if p["n"] not in vistas for x in falas(p)]
        if not novas:
            continue
        passadas = " ".join(t for p in partes if p["n"] in vistas for _, t in falas(p))
        doc = ler("SELECT doc FROM reunioes WHERE id = ? AND apagada = 0", rid)
        if not doc:
            continue
        try:
            f = pauta.acompanhar(json.loads(doc[0]["doc"] or "{}").get("name"), antes, passadas[-600:],
                                 [f"[{pauta.quando(t)}] {x}" for t, x in novas])
            feito = {"agora": f["agora"], "demandas": f["demandas"],
                     "linhas": antes["linhas"] + [{"t": novas[0][0], "texto": x} for x in f["novidades"]]}
            erro, vistas = None, [p["n"] for p in partes]
        except Exception as e:
            if not isinstance(e, pauta.Falha):
                traceback.print_exc()
            feito, erro = antes, str(e) if isinstance(e, pauta.Falha) else "Não consegui descrever este trecho."
        with trava:
            if ler("SELECT 1 FROM reunioes WHERE id = ? AND apagada = 0", rid):  # pode ter sido apagada enquanto isso
                gravar("INSERT INTO aovivo (reuniao, resultado, vistas, erro, em) VALUES (?, ?, ?, ?, ?) ON CONFLICT (reuniao) DO UPDATE SET resultado = excluded.resultado, vistas = excluded.vistas, erro = excluded.erro, em = excluded.em",
                       rid, json.dumps(feito, ensure_ascii=False), json.dumps(vistas), erro, agora())
        return True
    return False


def limpar_abandonados():
    """Envio que parou no meio e nunca voltou: vira erro, para não segurar a pauta nem o disco."""
    limite = agora() - ABANDONADO * 1000
    for p in ler("SELECT reuniao, n FROM partes WHERE estado = 'recebendo' AND mexida < ?", limite):
        apagar_audio(p["reuniao"], p["n"])
        gravar("UPDATE partes SET estado = 'erro', erro = 'O envio deste áudio não terminou.', tamanho = 0 WHERE reuniao = ? AND n = ? AND estado = 'recebendo'",
               p["reuniao"], p["n"])


def trabalhar(criar_transcritor):
    def repetir(passo, nome):
        while True:
            try:
                if passo():
                    continue
            except Exception:
                dizer("falha em", nome)
                traceback.print_exc()
                time.sleep(5)
            tem_trabalho.wait(5)
            tem_trabalho.clear()

    def transcricao():
        t = criar_transcritor()
        dizer("transcrição pronta")
        repetir(lambda: transcrever_proxima(t), "transcrição")

    def pautas():
        def passo():
            limpar_abandonados()
            return gerar_proxima()
        repetir(passo, "pauta")

    # Separadas: uma transcrição longa não segura a pauta de outra reunião, nem a pauta segura a descrição ao vivo.
    threading.Thread(target=transcricao, daemon=True).start()
    threading.Thread(target=pautas, daemon=True).start()
    threading.Thread(target=lambda: repetir(acompanhar_proxima, "descrição ao vivo"), daemon=True).start()


# ---------- entrada ----------
erros_de_senha = []


def assinar(validade):
    # A senha entra na assinatura: trocar a senha derruba as entradas antigas.
    return hmac.new(SEGREDO, f"{validade}|{SENHA}".encode(), hashlib.sha256).hexdigest()


def cookie_novo():
    v = int(time.time()) + VALIDADE
    return f"pautas={v}.{assinar(v)}; Path=/; Max-Age={VALIDADE}; HttpOnly; Secure; SameSite=Strict"


def cookie_vale(cabecalho):
    try:
        v, a = SimpleCookie(cabecalho or "")["pautas"].value.split(".")
        return int(v) > time.time() and hmac.compare_digest(a, assinar(int(v)))
    except Exception:
        return False


class Recusa(Exception):
    def __init__(self, codigo, erro, **extra):
        self.codigo, self.corpo = codigo, {"erro": erro, **extra}


class Pedido(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def log_message(self, *a):
        pass

    def responder(self, codigo, corpo=b"", tipo="application/json; charset=utf-8", **cab):
        if not isinstance(corpo, bytes):
            corpo = json.dumps(corpo, ensure_ascii=False).encode()
        self.send_response(codigo)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(corpo)))
        for k, v in {**SEGURANCA, "Cache-Control": "no-store", **cab}.items():
            self.send_header(k.replace("_", "-"), v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(corpo)

    def corpo(self, maximo):
        try:
            tamanho = int(self.headers["Content-Length"])
        except (TypeError, ValueError):
            tamanho = -1
        if not 0 <= tamanho <= maximo:
            self.close_connection = True
            raise Recusa(413, "Envio grande demais.")
        dados = self.rfile.read(tamanho)
        if len(dados) != tamanho:
            self.close_connection = True
            raise Recusa(400, "O envio foi interrompido.")
        self.lido = True
        return dados

    def corpo_json(self, maximo=MAX_DOC):
        try:
            v = json.loads(self.corpo(maximo) or b"{}")
        except ValueError:
            v = None
        if not isinstance(v, dict):
            raise Recusa(400, "Pedido inválido.")
        return v

    def atender(self):
        self.lido = False
        url = urlsplit(self.path)
        try:
            if not url.path.startswith("/api/"):
                return self.estatico(url.path)
            self.api(url.path[5:], {k: v[0] for k, v in parse_qs(url.query).items()})
        except Recusa as r:
            if not self.lido and int(self.headers.get("Content-Length") or 0):
                self.close_connection = True
            self.responder(r.codigo, r.corpo)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception:
            traceback.print_exc()
            self.close_connection = True
            self.responder(500, {"erro": "Erro no servidor."})

    do_GET = do_HEAD = do_PUT = do_POST = do_DELETE = atender

    def estatico(self, caminho):
        if self.command not in ("GET", "HEAD"):
            raise Recusa(405, "Não permitido.")
        nome = caminho.lstrip("/") or "index.html"
        ext = os.path.splitext(nome)[1]
        if not re.fullmatch(r"[a-z0-9-]+\.[a-z]+", nome) or ext not in TIPOS or not os.path.isfile(os.path.join(WEB, nome)):
            raise Recusa(404, "Não encontrado.")
        with open(os.path.join(WEB, nome), "rb") as f:
            self.responder(200, f.read(), TIPOS[ext], Cache_Control="no-cache")

    def api(self, rota, q):
        m = self.command
        if rota == "saude":
            return self.responder(200, {"ok": True})
        if rota == "entrar" and m == "POST":
            return self.entrar()
        if not cookie_vale(self.headers.get("Cookie")):
            raise Recusa(401, "Entre com a sua senha.")

        if rota == "reunioes" and m == "GET":
            desde = int(q["desde"]) if q.get("desde", "").isdigit() else 0
            lista = ler("SELECT * FROM reunioes WHERE atualizado > ? ORDER BY atualizado", desde)
            return self.responder(200, {"reunioes": [
                {"id": r["id"], "apagada": bool(r["apagada"]), "atualizado": r["atualizado"], "doc": json.loads(r["doc"]) if r["doc"] else None}
                for r in lista]})

        a = re.fullmatch(r"reunioes/([a-z0-9]{6,20})(?:/(situacao|pauta|partes/(\d{1,15})(/de-novo)?))?", rota)
        if not a:
            raise Recusa(404, "Não encontrado.")
        rid, sub, n, de_novo = a[1], a[2], a[3] and int(a[3]), a[4]
        if n is None and sub is None and m == "PUT":
            return self.guardar(rid)
        if n is None and sub is None and m == "DELETE":
            return self.apagar(rid)
        if sub == "situacao" and m == "GET":
            return self.responder(200, situacao(rid))
        if sub == "pauta" and m == "POST":
            return self.pedir_pauta(rid)
        if n is not None and not de_novo and m == "PUT":
            return self.receber(rid, n, q)
        if de_novo and m == "POST":
            if not os.path.exists(arquivo_de(rid, n)):
                raise Recusa(409, "O áudio não está mais no servidor. Envie de novo.")
            gravar("UPDATE partes SET estado = 'fila', erro = NULL, mexida = ? WHERE reuniao = ? AND n = ? AND estado = 'erro'", agora(), rid, n)
            tem_trabalho.set()
            return self.responder(200, situacao(rid))
        raise Recusa(405, "Não permitido.")

    def entrar(self):
        with trava:
            erros_de_senha[:] = [t for t in erros_de_senha if t > time.time() - 600]
            if len(erros_de_senha) >= 10:
                raise Recusa(429, "Muitas tentativas. Espere 10 minutos.")
        senha = str(self.corpo_json(4096).get("senha") or "")
        if not hmac.compare_digest(senha.encode(), SENHA.encode()):
            with trava:
                erros_de_senha.append(time.time())
            raise Recusa(403, "Senha incorreta.")
        self.responder(200, {"ok": True}, Set_Cookie=cookie_novo())

    def existe(self, rid):
        r = ler("SELECT apagada FROM reunioes WHERE id = ?", rid)
        if r and r[0]["apagada"]:
            raise Recusa(410, "Esta reunião foi apagada.")
        return bool(r)

    def guardar(self, rid):
        doc = self.corpo_json()
        self.existe(rid)
        t = agora()
        gravar("INSERT INTO reunioes (id, doc, atualizado) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET doc = excluded.doc, atualizado = excluded.atualizado",
               rid, json.dumps(doc, ensure_ascii=False), t)
        self.responder(200, {"atualizado": t})

    def apagar(self, rid):
        with trava:
            for p in ler("SELECT n FROM partes WHERE reuniao = ?", rid):
                apagar_audio(rid, p["n"])
            gravar("DELETE FROM partes WHERE reuniao = ?", rid)
            gravar("DELETE FROM pautas WHERE reuniao = ?", rid)
            gravar("DELETE FROM aovivo WHERE reuniao = ?", rid)
            # Fica só a marca de apagada, para os outros aparelhos apagarem também.
            gravar("INSERT INTO reunioes (id, doc, atualizado, apagada) VALUES (?, NULL, ?, 1) ON CONFLICT (id) DO UPDATE SET doc = NULL, apagada = 1, atualizado = excluded.atualizado",
                   rid, agora())
        self.responder(200, {"ok": True})

    def receber(self, rid, n, q):
        """Um pedaço do áudio, a partir da posição `pos`. Se a conexão cair, o app continua de onde parou."""
        dados = self.corpo(MAX_PEDACO)
        self.existe(rid)
        try:
            pos, inicio = int(q["pos"]), int(q["inicio"])
        except (KeyError, ValueError):
            raise Recusa(400, "Pedido inválido.")
        tipo = "arquivo" if q.get("tipo") == "arquivo" else "gravacao"
        if shutil.disk_usage(DADOS).free < LIVRE_MINIMO:
            raise Recusa(507, "O servidor está com pouco espaço. O áudio continua no aparelho.")
        with trava:
            p = ler("SELECT * FROM partes WHERE reuniao = ? AND n = ?", rid, n)
            if p and p[0]["estado"] in ("fila", "transcrevendo", "pronta"):
                return self.responder(200, {"tamanho": p[0]["tamanho"], "completa": True})
            tamanho = p[0]["tamanho"] if p and p[0]["estado"] == "recebendo" else 0
            if pos != tamanho:
                raise Recusa(409, "Posição diferente.", tamanho=tamanho)
            if pos + len(dados) > MAX_AUDIO:
                raise Recusa(413, "Áudio grande demais.")
            with open(arquivo_de(rid, n), "r+b" if tamanho else "wb") as f:
                f.seek(tamanho)
                f.truncate()
                f.write(dados)
                f.flush()
                os.fsync(f.fileno())
            tamanho += len(dados)
            estado = "fila" if q.get("fim") == "1" else "recebendo"
            gravar("""INSERT INTO partes (reuniao, n, tipo, inicio, estado, tamanho, mexida) VALUES (?, ?, ?, ?, ?, ?, ?)
                      ON CONFLICT (reuniao, n) DO UPDATE SET estado = excluded.estado, tamanho = excluded.tamanho, erro = NULL, mexida = excluded.mexida""",
                   rid, n, tipo, inicio, estado, tamanho, agora())
        if estado == "fila":
            tem_trabalho.set()
        self.responder(200, {"tamanho": tamanho, "completa": estado == "fila"})

    def pedir_pauta(self, rid):
        espera = self.corpo_json().get("espera") or []
        if not isinstance(espera, list) or not all(isinstance(x, int) for x in espera):
            raise Recusa(400, "Pedido inválido.")
        if not self.existe(rid):
            raise Recusa(404, "Esta reunião ainda não chegou ao servidor.")
        gravar("INSERT INTO pautas (reuniao, estado, espera, em) VALUES (?, 'aguardando', ?, ?) ON CONFLICT (reuniao) DO UPDATE SET estado = 'aguardando', espera = excluded.espera, erro = NULL, em = excluded.em",
               rid, json.dumps(espera), agora())
        tem_trabalho.set()
        self.responder(202, situacao(rid))


def criar_transcritor():
    from transcritor import Transcritor
    return Transcritor(MODELOS, int(os.environ.get("FIOS") or 2))


def ligar(porta, criar=criar_transcritor):
    global banco
    if len(SENHA) < 10 or len(SEGREDO) < 32:
        sys.exit("Preencha APP_SENHA (10 letras ou mais) e SESSAO_SEGREDO (32 ou mais) no .env.")
    os.umask(0o077)
    banco = abrir_banco()
    trabalhar(criar)
    s = ThreadingHTTPServer(("0.0.0.0", porta), Pedido)
    s.daemon_threads = True
    return s


if __name__ == "__main__":
    s = ligar(int(os.environ.get("PORTA") or 8000))
    dizer("no ar")
    s.serve_forever()
