"""אורז כל סקיל לקובץ zip שמותקן ב-claude.ai (הגדרות > יכולות > סקילים): תיקיית הסקיל בשורש ה-zip, בלי evals."""
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).parent
SKILLS = ["htl-foi-request", "foi-request-il"]
OUT = ROOT / "dist"


def pack(name):
    src = ROOT / name
    OUT.mkdir(exist_ok=True)
    dest = OUT / f"{name}.zip"
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(src.rglob("*")):
            rel = f.relative_to(src)
            if f.is_dir() or rel.parts[0] == "evals":
                continue
            z.write(f, f"{name}/{rel.as_posix()}")
    return dest


if __name__ == "__main__":
    for n in sys.argv[1:] or SKILLS:
        d = pack(n)
        with zipfile.ZipFile(d) as z:
            print(d.name, d.stat().st_size, "bytes:", ", ".join(z.namelist()))
