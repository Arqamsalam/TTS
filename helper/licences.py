"""Collect the licences of everything that goes into the installer: python helper/licences.py output.txt"""
import re
import sys
from importlib import metadata

HEAD = """Aloud includes the free components below, each with its own licence.
The source code of Aloud is at https://github.com/Arqamsalam/TTS

eSpeak NG, https://github.com/espeak-ng/espeak-ng, GNU GPL version 3 or later (text below, under phonemizer)
Kokoro-82M voice, https://huggingface.co/hexgrad/Kokoro-82M, Apache License 2.0
Piper voices Kristin and John, by Bryce Beattie from LibriVox recordings, https://huggingface.co/rhasspy/piper-voices, public domain
Python, https://www.python.org, PSF License
"""


def needed(names: list[str]) -> dict[str, metadata.Distribution]:
    found: dict[str, metadata.Distribution] = {}
    while names:
        name = re.split(r"[^\w.-]", names.pop())[0]
        key = re.sub(r"[-_.]+", "-", name).lower()
        if key in found:
            continue
        try:
            found[key] = metadata.distribution(name)
        except metadata.PackageNotFoundError:
            continue  # only for other systems
        names += [r for r in found[key].requires or [] if "extra ==" not in r]
    return found


def main(output: str) -> None:
    with open("requirements-helper.txt", encoding="utf-8") as file:
        packages = needed(file.read().split())
    parts = [HEAD]
    for name, package in sorted(packages.items()):
        about = package.metadata
        licence = about.get("License-Expression") or "; ".join(
            c.split(" :: ")[-1] for c in about.get_all("Classifier") or [] if c.startswith("License")) or (about.get("License") or "").split("\n")[0]
        link = about.get("Home-page") or next(iter(about.get_all("Project-URL") or []), "").split(", ")[-1] or f"https://pypi.org/project/{name}/"
        parts.append(f"{'=' * 78}\n{name} {package.version}\n{licence}\n{link}\n")
        for file in package.files or []:
            if re.match(r"(licen[cs]e|copying|notice)", file.name, re.I) and not file.name.endswith(".py"):
                parts.append(file.locate().read_text("utf-8", "replace"))
    with open(output, "w", encoding="utf-8") as file:
        file.write("\n".join(parts))


main(sys.argv[1])
