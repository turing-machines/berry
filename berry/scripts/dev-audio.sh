#!/usr/bin/env bash
# Local audio workers for the development Cloud: the acoustic pool (Silero + WeSpeaker, CPU) and the ASR pool
# (Parakeet TDT, on the GPU when there is one). `start` provisions the models and the virtual environments once,
# starts both workers and writes cloud/.runtime/audio.env, which scripts/dev.sh hands the Cloud; `stop` ends
# them; `status` reads their readiness. Weights live outside the repository, under $BERRY_MODELS (~/berry-models).
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
RUNTIME=cloud/.runtime
MODELS="${BERRY_MODELS:-$HOME/berry-models}"
mkdir -p "$RUNTIME" "$MODELS/audio" "$MODELS/asr"

VAD_SHA=597d30b3ec076608d059477bb14cfeffdf951bf5cae370d38f65d33bbfe82004
SPEAKER_SHA=7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068
NEMO_SHA=3cbdc85877e668ca7b82d0d56770eb1fac76691f55d6b97545e8d61ca588d10d
NEMO_URL=https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3/resolve/541d1f99c6b0c3cd0b11a95167540bb8edefd82b/parakeet-tdt-0.6b-v3.nemo
VAD_URL=https://raw.githubusercontent.com/snakers4/silero-vad/v6.0/src/silero_vad/data/silero_vad.onnx
SPEAKER_URL=https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/main/voxceleb_resnet34_LM.onnx

digest() { sha256sum "$1" | cut -d' ' -f1; }
fetch() { # url path sha256
  if [[ ! -f "$2" || "$(digest "$2")" != "$3" ]]; then
    echo "dev-audio: fetching $(basename "$2")"
    curl -fL --retry 3 --retry-delay 5 -C - -o "$2.part" "$1" && mv "$2.part" "$2"
  fi
  [[ "$(digest "$2")" == "$3" ]] || { echo "dev-audio: digest mismatch for $2" >&2; exit 1; }
}
ready() { curl -fsS --max-time 2 "http://127.0.0.1:$1/ready" 2>/dev/null; }
wait_ready() { # port name seconds
  for _ in $(seq 1 "$3"); do ready "$1" >/dev/null && return 0; sleep 1; done
  echo "dev-audio: $2 did not become ready; see $RUNTIME/$2.log" >&2; exit 1
}
stop_one() { # name
  if [[ -f "$RUNTIME/$1.pid" ]]; then kill "$(cat "$RUNTIME/$1.pid")" 2>/dev/null || true; rm -f "$RUNTIME/$1.pid"; fi
}

case "${1:-start}" in
start)
  command -v uv >/dev/null || { echo "dev-audio: install uv first (https://docs.astral.sh/uv/)" >&2; exit 1; }
  fetch "$VAD_URL" "$MODELS/audio/silero.onnx" "$VAD_SHA"
  fetch "$SPEAKER_URL" "$MODELS/audio/wespeaker.onnx" "$SPEAKER_SHA"
  fetch "$NEMO_URL" "$MODELS/asr/parakeet.nemo" "$NEMO_SHA"
  if [[ ! -f "$MODELS/asr/tokenizer.model" ]]; then
    member=$(tar tf "$MODELS/asr/parakeet.nemo" | grep -E 'tokenizer\.model$' | head -1)
    tar xf "$MODELS/asr/parakeet.nemo" -O "$member" > "$MODELS/asr/tokenizer.model"
  fi
  TOKENIZER_SHA=$(digest "$MODELS/asr/tokenizer.model")
  [[ -x "$RUNTIME/venv-audio/bin/python" ]] || uv venv -q --python 3.12 "$RUNTIME/venv-audio"
  uv pip install -q --python "$RUNTIME/venv-audio/bin/python" -r cloud/audio/requirements.txt
  if nvidia-smi >/dev/null 2>&1; then DEVICE=cuda; TORCH_INDEX=https://download.pytorch.org/whl/cu128; else DEVICE=cpu; TORCH_INDEX=https://download.pytorch.org/whl/cpu; fi
  [[ -x "$RUNTIME/venv-asr/bin/python" ]] || uv venv -q --python 3.12 "$RUNTIME/venv-asr"
  uv pip install -q --python "$RUNTIME/venv-asr/bin/python" --index-url "$TORCH_INDEX" --extra-index-url https://pypi.org/simple --index-strategy unsafe-best-match -r cloud/asr/requirements.txt
  [[ -f "$RUNTIME/audio.key" ]] || openssl rand -hex 24 > "$RUNTIME/audio.key"
  KEY=$(cat "$RUNTIME/audio.key")
  stop_one audio-worker; stop_one asr-worker
  ( cd cloud/audio && AUDIO_WORKER_KEY="$KEY" AUDIO_VAD_SHA256="$VAD_SHA" AUDIO_SPEAKER_SHA256="$SPEAKER_SHA" AUDIO_MODEL_DIRECTORY="$MODELS/audio" \
      nohup "$ROOT/$RUNTIME/venv-audio/bin/uvicorn" app:create_app --factory --host 127.0.0.1 --port 8610 --no-access-log > "$ROOT/$RUNTIME/audio-worker.log" 2>&1 & echo $! > "$ROOT/$RUNTIME/audio-worker.pid" )
  ( cd cloud/asr && PYTHONPATH=../audio ASR_WORKER_KEY="$KEY" ASR_WEIGHTS_SHA256="$NEMO_SHA" ASR_TOKENIZER_SHA256="$TOKENIZER_SHA" ASR_DEVICE="$DEVICE" ASR_MODEL_DIRECTORY="$MODELS/asr" HF_HUB_OFFLINE=1 \
      nohup "$ROOT/$RUNTIME/venv-asr/bin/uvicorn" app:create_app --factory --host 127.0.0.1 --port 8620 --limit-concurrency 16 --no-access-log > "$ROOT/$RUNTIME/asr-worker.log" 2>&1 & echo $! > "$ROOT/$RUNTIME/asr-worker.pid" )
  wait_ready 8610 audio-worker 60
  wait_ready 8620 asr-worker 300
  ASR_MODEL=$(ready 8620 | python3 -c 'import json,sys; print(json.load(sys.stdin)["model"])')
  ACOUSTIC_MODEL=$(ready 8610 | python3 -c 'import json,sys; print(json.load(sys.stdin)["model"])')
  # Development thresholds for the acoustic worker's identity: enough to see owner and other labels on this
  # laptop, not a calibration; production values come from a measured corpus (cloud/docs/audio.md).
  cat > "$RUNTIME/audio.env" <<ENV
CLOUD_AUDIO_URL=http://127.0.0.1:8610/v1/features
CLOUD_AUDIO_KEY=$KEY
CLOUD_AUDIO_UNITS_PER_SECOND=1000
CLOUD_ASR_URL=http://127.0.0.1:8620/v1/transcribe
CLOUD_ASR_KEY=$KEY
CLOUD_ASR_MODEL=$ASR_MODEL
CLOUD_ASR_UNITS_PER_SECOND=2000
CLOUD_AUDIO_OWNER_POLICY={"model":"$ACOUSTIC_MODEL","threshold":0.35,"enrollmentSimilarity":0.45}
ENV
  echo "dev-audio: acoustic worker on 8610, ASR worker ($DEVICE) on 8620; $RUNTIME/audio.env written for scripts/dev.sh"
  ;;
stop)
  stop_one audio-worker; stop_one asr-worker
  echo "dev-audio: workers stopped"
  ;;
status)
  echo "audio: $(ready 8610 || echo down)"
  echo "asr:   $(ready 8620 || echo down)"
  ;;
*) echo "usage: scripts/dev-audio.sh [start|stop|status]" >&2; exit 2 ;;
esac
