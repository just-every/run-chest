"""Single-installation, loopback transcription service. Original bytes are transient."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from threading import Lock
from time import monotonic

from faster_whisper import WhisperModel
import numpy as np

MAX_BYTES = 50_000_000
MAX_SECONDS = 1800
SAMPLE_RATE = 16_000
MAX_SEGMENTS = 5000
MAX_TEXT = 75_000
DEMUXERS = {
    "video/mp4": "mov", "video/quicktime": "mov", "audio/mp4": "mov",
    "audio/mpeg": "mp3", "audio/wav": "wav",
}
JOB_PATH = re.compile(r"/transcriptions/([a-f0-9]{64})")


def transcribe(model, label, checksum, original, demuxer):
    # Force an admitted demuxer, disable QuickTime external data references (off
    # by default), and permit no network protocols or user-supplied paths.
    with tempfile.TemporaryFile(prefix="chest-speech-") as source:
        source.write(original)
        source.seek(0)
        fd = source.fileno()
        del original
        demuxer_options = ["-enable_drefs", "0"] if demuxer == "mov" else []
        decoded = subprocess.run([
            "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-filter_threads", "1",
            "-protocol_whitelist", "file", "-threads", "1", "-f", demuxer,
            *demuxer_options, "-i", f"/dev/fd/{fd}", "-map", "0:a:0",
            "-vn", "-sn", "-dn", "-t", str(MAX_SECONDS + 1),
            "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", "pipe:1",
        ], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=90, check=False, pass_fds=(fd,))
    if decoded.returncode or not decoded.stdout:
        return {"state": "no_audio", "checksum": checksum}

    samples = np.frombuffer(decoded.stdout, dtype="<f4")
    partial = len(samples) > MAX_SECONDS * SAMPLE_RATE
    samples = samples[:MAX_SECONDS * SAMPLE_RATE]
    duration = len(samples) * 1000 // SAMPLE_RATE
    spoken, info = model.transcribe(samples, task="transcribe", beam_size=3, vad_filter=True)
    language = info.language
    if language not in {"en", "es"} and info.duration_after_vad > 0:
        return {"state": "unsupported_language", "checksum": checksum}
    segments, chars = [], 0
    for segment in spoken:
        text = " ".join(segment.text.split())
        start = min(duration, round(segment.start * 1000))
        end = min(duration, round(segment.end * 1000))
        if not text or end <= start:
            continue
        chars += len(text)
        if chars > MAX_TEXT or len(segments) == MAX_SEGMENTS:
            partial = True
            duration = start
            break
        segments.append({"startMs": start, "endMs": end, "text": text})
    if partial and segments:
        duration = max(duration, segments[-1]["endMs"])
    return {
        "state": "done", "checksum": checksum, "model": label,
        "language": language if segments else None,
        "confidence": info.language_probability if segments else None,
        "segments": segments, "indexedThroughMs": duration, "partial": partial,
    }


class Runner:
    def __init__(self, model, label):
        self.model = model
        self.label = label
        self.lock = Lock()
        self.executor = ThreadPoolExecutor(max_workers=1)
        self.active = None
        self.discard_active = False
        self.receipts = {}
        self.erased = {}

    def prune(self):
        for checksum, (expires, _) in list(self.receipts.items()):
            if expires <= monotonic():
                del self.receipts[checksum]
        for checksum, expires in list(self.erased.items()):
            if expires <= monotonic():
                del self.erased[checksum]

    def run(self, checksum, original, demuxer):
        try:
            result = transcribe(self.model, self.label, checksum, original, demuxer)
        except Exception:
            result = {"state": "failed", "checksum": checksum}
        with self.lock:
            self.prune()
            if not self.discard_active:
                if len(self.receipts) >= 32:
                    del self.receipts[next(iter(self.receipts))]
                self.receipts[checksum] = (monotonic() + 600, result)
            self.active = None
            self.discard_active = False


def handler(runner, token):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def setup(self):
            self.request.settimeout(15)
            super().setup()

        def log_message(self, *args):
            pass

        def reply(self, status, result=None):
            body = json.dumps(result, ensure_ascii=False).encode() if result is not None else b""
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            # Some responses return before consuming the request body. Close
            # the connection explicitly so it cannot be reused for another job.
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(body)

        def checked(self):
            auth = self.headers.get("Authorization", "").encode()
            if not compare_digest(auth, token):
                self.reply(401)
                return None
            match = JOB_PATH.fullmatch(self.path)
            if not match:
                self.reply(404)
                return None
            return match[1]

        def do_GET(self):
            checksum = self.checked()
            if not checksum:
                return
            with runner.lock:
                runner.prune()
                result = runner.receipts.get(checksum)
                # Return unexpected runner failures once so "Read again" can
                # submit the original again after the operator fixes the cause.
                if result and result[1]["state"] == "failed":
                    del runner.receipts[checksum]
                active = runner.active == checksum
            if result:
                self.reply(200, result[1])
            else:
                self.reply(202 if active else 404)

        def do_POST(self):
            checksum = self.checked()
            if not checksum:
                return
            length = self.headers.get("Content-Length", "")
            demuxer = DEMUXERS.get(self.headers.get("Content-Type"))
            if not re.fullmatch(r"[1-9][0-9]{0,7}", length) or int(length) > MAX_BYTES or not demuxer:
                self.reply(400)
                return
            with runner.lock:
                runner.prune()
                erased = checksum in runner.erased
                busy = runner.active is not None
                same = runner.active == checksum or checksum in runner.receipts
                if not erased and not busy and not same:
                    runner.active = checksum
            if erased:
                self.reply(429)
                return
            if same or busy:
                self.reply(202 if same else 429)
                return
            submitted = False
            try:
                original = self.rfile.read(int(length))
                if len(original) != int(length) or hashlib.sha256(original).hexdigest() != checksum:
                    self.reply(400)
                    return
                runner.executor.submit(runner.run, checksum, original, demuxer)
                submitted = True
                self.reply(202)
            finally:
                if not submitted:
                    with runner.lock:
                        runner.active = None
                        runner.discard_active = False

        def do_DELETE(self):
            checksum = self.checked()
            if not checksum:
                return
            with runner.lock:
                runner.prune()
                runner.receipts.pop(checksum, None)
                # A Worker may already have started uploading this original.
                runner.erased[checksum] = monotonic() + 30
                active = runner.active == checksum
                if active:
                    runner.discard_active = True
            self.reply(202 if active else 204)

    return Handler


class Server(ThreadingHTTPServer):
    def __init__(self, port, runner, token):
        self.runner = runner
        super().__init__(("127.0.0.1", port), handler(runner, token))

    def service_actions(self):
        with self.runner.lock:
            self.runner.prune()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", type=Path, required=True, help="Path to a local multilingual CTranslate2 Whisper model")
    parser.add_argument("--port", type=int, default=8795)
    args = parser.parse_args()
    token = os.environ.get("CHEST_SPEECH_TOKEN", "")
    if len(token) < 32 or not token.isascii() or any(c.isspace() for c in token):
        parser.error("Set CHEST_SPEECH_TOKEN to a private ASCII value of at least 32 characters")
    if not (args.model / "tokenizer.json").is_file() or not re.fullmatch(r"[\w.-]{1,100}", args.model.name, re.ASCII):
        parser.error("Choose a complete local model directory with a short name and tokenizer.json")
    model = WhisperModel(str(args.model.resolve()), device="cpu", compute_type="int8", cpu_threads=2, local_files_only=True)
    if "es" not in model.supported_languages:
        parser.error("Choose a multilingual model, such as Whisper base")
    runner = Runner(model, f"faster-whisper/{args.model.name}")
    with Server(args.port, runner, f"Bearer {token}".encode()) as server:
        print(f"CHEST_SPEECH_READY {server.server_port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
