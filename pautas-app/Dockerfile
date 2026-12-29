FROM python:3.13-slim AS modelos
# Whisper small e detector de voz, da página oficial do sherpa-onnx. O código confere se o arquivo é exatamente o testado.
RUN python - <<'PY'
import hashlib, os, tarfile, urllib.request
base = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"
os.mkdir("/modelos")
for nome, certo in {
    "sherpa-onnx-whisper-small.tar.bz2": "486a46afbb7ba798507190ffe02fea2dd726049af212e774537efac6afb210a6",
    "silero_vad.onnx": "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
}.items():
    destino = "/modelos/" + nome
    urllib.request.urlretrieve(base + nome, destino)
    with open(destino, "rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != certo:
            raise SystemExit("arquivo diferente do esperado: " + nome)
pacote = "/modelos/sherpa-onnx-whisper-small.tar.bz2"
with tarfile.open(pacote) as t:
    for m in t:
        nome = os.path.basename(m.name)
        if nome in ("small-encoder.int8.onnx", "small-decoder.int8.onnx", "small-tokens.txt"):
            with open("/modelos/" + nome, "wb") as f:
                f.write(t.extractfile(m).read())
os.remove(pacote)
PY

FROM python:3.13-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements.txt .
RUN pip install --no-cache-dir --only-binary :all: -r requirements.txt
COPY --from=modelos --chmod=a+rX /modelos /modelos
COPY --chmod=a+rX servidor/*.py servidor/
COPY --chmod=a+rX web web
RUN useradd --uid 10001 pautas && install -d -o pautas -m 700 /dados
USER pautas
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/api/saude', timeout=4)"]
CMD ["python", "servidor/servidor.py"]
