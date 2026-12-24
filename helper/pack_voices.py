"""Gather the voices that are installed with Aloud, so that it never has to download one: python helper/pack_voices.py folder"""
import hashlib
import json
import shutil
import sys
import urllib.request
from pathlib import Path

import numpy as np

KOKORO = Path(__file__).parent.parent / "web" / "public" / "voices"  # the website uses the same files
PIPER = "https://huggingface.co/rhasspy/piper-voices/resolve/97f2183611472245675bc257b5849a85ad0e853e/en/en_US"
QUICK = {
    "kristin.onnx": "5849957f929cbf720c258f8458692d6103fff2f0e3d3b19c8259474bb06a18d4",
    "kristin.json": "5681426d4aead22195de70531eeeeddb46493cfaffc5764b2ea3db73428b651c",
    "john.onnx": "789c6c875726e627ddee93d51d8727859abe9c091c3d141591f4b83c2072e988",
    "john.json": "af60f177b6b550f3d7a302720c0fb89e7f94a82b5dca464775ef63b1c69ba09a",
}


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    shutil.copy(KOKORO / "model_quantized.onnx", folder / "model.onnx")
    np.savez(folder / "voices.npz", **{f.stem: np.fromfile(f, np.float32).reshape(-1, 1, 256) for f in KOKORO.glob("*.bin")})
    for file, expected in QUICK.items():
        name, kind = file.split(".")
        ending = "onnx" if kind == "onnx" else "onnx.json"
        with urllib.request.urlopen(f"{PIPER}/{name}/medium/en_US-{name}-medium.{ending}", timeout=120) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != expected:
            sys.exit(f"{file} is not the file it should be")
        if kind == "json":
            json.loads(data)
        (folder / file).write_bytes(data)


main(Path(sys.argv[1]))
