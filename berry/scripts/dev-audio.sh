#!/usr/bin/env bash
# Assets for the development Cloud's speech workers: the acoustic pool (Silero + WeSpeaker, CPU) and the ASR pool
# (Parakeet TDT, on the GPU when there is one). `provision` fetches the weights, builds the two virtual environments
# and mints the private key once; the launcher (cloud/scripts/dev-speech.ts) starts and watches the workers with
# every `npm run dev`. `stop` ends them, `status` reads their readiness. Weights live outside the repository, under
# $BERRY_MODELS (~/berry-models); their digests are the ones in cloud/audio/models.json and cloud/asr/models.json.
set -euo pipefail
cd "$(dirname "$0")/.."
RUNTIME=cloud/.runtime
MODELS="${BERRY_MODELS:-$HOME/berry-models}"
mkdir -p "$RUNTIME" "$MODELS/audio" "$MODELS/asr"
digest() { sha256sum "$1" | cut -d' ' -f1; }
field() { # file entry key
  python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]][sys.argv[3]])' "$1" "$2" "$3"
}
fetch() { # url path sha256
  if [[ ! -f "$2" || "$(digest "$2")" != "$3" ]]; then
    echo "dev-audio: fetching $(basename "$2")"
    curl -fL --retry 3 --retry-delay 5 -C - -o "$2.part" "$1" && mv "$2.part" "$2"
  fi
  [[ "$(digest "$2")" == "$3" ]] || { echo "dev-audio: digest mismatch for $2" >&2; exit 1; }
}
ready() { curl -fsS --max-time 2 "http://127.0.0.1:$1/ready" 2>/dev/null; }
stop_one() { # name port
  if [[ -f "$RUNTIME/$1.pid" ]]; then
    pid=$(cat "$RUNTIME/$1.pid")
    # After a reboot the number belongs to whatever came next; only this worker's own command is signalled.
    if tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -q -- "uvicorn.*--port $2"; then kill "$pid" 2>/dev/null || true; fi
    rm -f "$RUNTIME/$1.pid"
  fi
}
case "${1:-provision}" in
provision)
  command -v uv >/dev/null || { echo "dev-audio: install uv first (https://docs.astral.sh/uv/)" >&2; exit 1; }
  fetch "$(field cloud/audio/models.json silero.onnx url)" "$MODELS/audio/silero.onnx" "$(field cloud/audio/models.json silero.onnx sha256)"
  fetch "$(field cloud/audio/models.json wespeaker.onnx url)" "$MODELS/audio/wespeaker.onnx" "$(field cloud/audio/models.json wespeaker.onnx sha256)"
  fetch "$(field cloud/asr/models.json parakeet.nemo url)" "$MODELS/asr/parakeet.nemo" "$(field cloud/asr/models.json parakeet.nemo sha256)"
  if [[ ! -f "$MODELS/asr/tokenizer.model" ]]; then
    member=$(tar tf "$MODELS/asr/parakeet.nemo" | grep -E 'tokenizer\.model$' | head -1)
    tar xf "$MODELS/asr/parakeet.nemo" -O "$member" > "$MODELS/asr/tokenizer.model"
  fi
  [[ -x "$RUNTIME/venv-audio/bin/python" ]] || uv venv -q --python 3.12 "$RUNTIME/venv-audio"
  uv pip install -q --python "$RUNTIME/venv-audio/bin/python" -r cloud/audio/requirements.txt
  if nvidia-smi >/dev/null 2>&1; then TORCH_INDEX=https://download.pytorch.org/whl/cu128; else TORCH_INDEX=https://download.pytorch.org/whl/cpu; fi
  [[ -x "$RUNTIME/venv-asr/bin/python" ]] || uv venv -q --python 3.12 "$RUNTIME/venv-asr"
  uv pip install -q --python "$RUNTIME/venv-asr/bin/python" --index-url "$TORCH_INDEX" --extra-index-url https://pypi.org/simple --index-strategy unsafe-best-match -r cloud/asr/requirements.txt
  [[ -f "$RUNTIME/audio.key" ]] || openssl rand -hex 24 > "$RUNTIME/audio.key"
  echo "dev-audio: provisioned; npm run dev starts the acoustic worker on 8610 and the ASR worker on 8620 and watches them"
  ;;
stop)
  stop_one audio-worker 8610; stop_one asr-worker 8620
  echo "dev-audio: workers stopped"
  ;;
status)
  echo "audio: $(ready 8610 || echo down)"
  echo "asr:   $(ready 8620 || echo down)"
  ;;
*) echo "usage: scripts/dev-audio.sh [provision|stop|status]" >&2; exit 2 ;;
esac
