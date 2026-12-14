#!/usr/bin/env bash
# Installe whisper.cpp (Homebrew, accéléré Metal sur Apple Silicon) et télécharge un modèle.
# Usage : npm run whisper:setup [-- <modèle>]
#   large-v3-turbo-q5_0 (défaut, ~550 Mo) : bonne qualité en français, rapide sur M1-M4
#   small-q5_1          (~190 Mo)         : plus rapide, un peu moins précis
#   base-q5_1           (~60 Mo)          : très rapide, qualité limitée
set -euo pipefail

MODEL="${1:-large-v3-turbo-q5_0}"
FILE="models/ggml-${MODEL}.bin"

if ! command -v whisper-server >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "→ Installation de whisper.cpp avec Homebrew…"
    brew install whisper-cpp
  else
    echo "whisper-server introuvable et Homebrew absent."
    echo "Installez whisper.cpp (https://github.com/ggml-org/whisper.cpp) puis relancez."
    exit 1
  fi
fi

mkdir -p models
if [ -f "$FILE" ]; then
  echo "→ Modèle déjà présent : $FILE"
else
  echo "→ Téléchargement du modèle ${MODEL}…"
  curl -L --fail --progress-bar -o "${FILE}.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-${MODEL}.bin"
  mv "${FILE}.part" "$FILE"
fi

echo ""
echo "Prêt. Dans .env :"
echo "  STT_ENGINE=whisper"
echo "  WHISPER_MODEL=${FILE}"
echo "Puis : npm run dev   (ou npm run bench -- --engine whisper pour mesurer les latences)"
