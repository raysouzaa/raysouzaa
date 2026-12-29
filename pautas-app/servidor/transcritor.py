"""Áudio em texto, no próprio servidor (Whisper small). Nenhum áudio sai daqui."""
import os
import threading

import av
import numpy as np
import sherpa_onnx

TAXA = 16000
# O Whisper trabalha com janelas de até 30 s. Cada trecho fecha numa pausa antes disso.
TRECHO_MAX = 26.0
PAUSA_LONGA = 6.0


def abrir_audio(caminho, destino):
    """Converte qualquer formato (m4a do iPhone, webm, mp3, wav) para 16 kHz mono no arquivo `destino`.

    Fica em disco, e não na memória, para uma reunião de horas não derrubar o servidor.
    Um arquivo cortado no fim (app fechado no meio) rende tudo o que dá para ler antes do corte.
    """
    lidos = 0
    with av.open(caminho) as arquivo, open(destino, "wb") as saida:
        if not arquivo.streams.audio:
            raise ValueError("O arquivo não tem áudio.")
        conversor = av.AudioResampler(format="s16", layout="mono", rate=TAXA)

        def escrever(quadro):
            return sum(saida.write(b.to_ndarray().tobytes()) for b in conversor.resample(quadro))

        try:
            for quadro in arquivo.decode(audio=0):
                lidos += escrever(quadro)
        except av.FFmpegError:
            if not lidos:
                raise
        lidos += escrever(None)
    return np.memmap(destino, dtype=np.int16, mode="r") if lidos else np.zeros(0, dtype=np.int16)


def normal(som):
    return som.astype(np.float32) / 32768


def juntar(falas, total):
    """Une falas vizinhas em trechos de até TRECHO_MAX segundos: dá contexto ao Whisper e poupa tempo."""
    trechos = []
    for ini, fim in falas:
        if trechos and fim - trechos[-1][0] <= TRECHO_MAX and ini - trechos[-1][1] <= PAUSA_LONGA:
            trechos[-1][1] = fim
        else:
            trechos.append([ini, fim])
    # Uma folga nas bordas evita comer a primeira e a última sílaba.
    return [(max(0.0, a - 0.2), min(total, b + 0.2)) for a, b in trechos]


class Transcritor:
    def __init__(self, pasta, fios):
        p = lambda nome: os.path.join(pasta, nome)
        self._trava = threading.Lock()
        self._rec = sherpa_onnx.OfflineRecognizer.from_whisper(
            encoder=p("small-encoder.int8.onnx"),
            decoder=p("small-decoder.int8.onnx"),
            tokens=p("small-tokens.txt"),
            language="pt",
            task="transcribe",
            num_threads=fios,
        )
        cfg = sherpa_onnx.VadModelConfig()
        cfg.silero_vad.model = p("silero_vad.onnx")
        cfg.silero_vad.threshold = 0.3  # baixo de propósito: melhor ouvir ruído do que perder quem fala longe
        cfg.silero_vad.min_silence_duration = 0.4
        cfg.silero_vad.min_speech_duration = 0.2
        cfg.silero_vad.max_speech_duration = 20
        cfg.sample_rate = TAXA
        self._cfg_vad = cfg

    def _falas(self, som):
        vad = sherpa_onnx.VoiceActivityDetector(self._cfg_vad, buffer_size_in_seconds=60)
        janela, falas = self._cfg_vad.silero_vad.window_size, []

        def colher():
            while not vad.empty():
                f = vad.front
                falas.append((f.start / TAXA, (f.start + len(f.samples)) / TAXA))
                vad.pop()

        for i in range(0, len(som), janela):
            bloco = normal(som[i : i + janela])
            if len(bloco) < janela:
                bloco = np.pad(bloco, (0, janela - len(bloco)))
            vad.accept_waveform(bloco)
            colher()
        vad.flush()
        colher()
        return falas

    def _texto(self, som):
        s = self._rec.create_stream()
        # O limite padrão (6 por segundo) corta frases em português no meio, sem dar erro.
        s.set_option("max_tokens_per_second", "25")
        s.accept_waveform(TAXA, som)
        self._rec.decode_stream(s)
        return s.result.text.strip()

    def transcrever(self, caminho):
        """Devolve (duração em segundos, [{"s": início, "texto": ...}])."""
        with self._trava:
            convertido = caminho + ".pcm"
            try:
                som = abrir_audio(caminho, convertido)
                total = len(som) / TAXA
                saida = []
                for ini, fim in juntar(self._falas(som), total):
                    texto = self._texto(normal(som[int(ini * TAXA) : int(fim * TAXA)]))
                    if any(c.isalnum() for c in texto):
                        saida.append({"s": round(ini, 1), "texto": texto})
                return round(total, 1), saida
            finally:
                if os.path.exists(convertido):
                    os.remove(convertido)
