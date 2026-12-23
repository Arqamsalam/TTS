"""Start Aloud. The first run sets everything up, so it takes a few minutes."""
import hashlib
import os
import subprocess
import sys
import threading
import time
import urllib.request
import venv
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
VENV = ROOT / ".venv"
PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
PORT = os.environ.get("PORT", "8000")


def install() -> None:
    wanted = hashlib.sha256((ROOT / "requirements.txt").read_bytes()).hexdigest()
    stamp = VENV / "installed"
    if stamp.exists() and stamp.read_text() == wanted:
        return
    print("Setting up. This happens once and takes a few minutes...")
    if not PYTHON.exists():
        venv.create(VENV, with_pip=True)
    subprocess.check_call([PYTHON, "-m", "pip", "install", "-q", "-r", ROOT / "requirements.txt"])
    stamp.write_text(wanted)


def open_when_ready(url: str) -> None:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for _ in range(120):
        try:
            opener.open(url + "/api/status", timeout=2)
        except OSError:
            time.sleep(0.5)
        else:
            webbrowser.open(url)
            return


if __name__ == "__main__":
    if not (3, 10) <= sys.version_info[:2] <= (3, 13):
        sys.exit(f"Aloud needs Python 3.10 to 3.13. This is {sys.version.split()[0]}.")
    install()
    address = f"http://127.0.0.1:{PORT}"
    print(f"Aloud is running at {address}  (press Ctrl+C to stop)")
    threading.Thread(target=open_when_ready, args=(address,), daemon=True).start()
    try:
        subprocess.call([PYTHON, "-m", "uvicorn", "app.main:app", "--port", PORT, "--log-level", "warning"], cwd=ROOT)
    except KeyboardInterrupt:
        pass
