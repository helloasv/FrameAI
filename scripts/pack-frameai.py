"""Assemble release assets from a clean FrameAI checkout and a public Windows binary."""
import argparse
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text("utf-8"))["version"]
PREFIX = "FrameAI-CC-" + VERSION


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("executable", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    require(not git("status", "--porcelain").strip(), "Commit and review changes before packaging")
    exe = args.executable.resolve()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    require(not any(output.iterdir()), "Use a fresh release directory")
    data = exe.read_bytes()
    require(data[:2] == b"MZ", "Expected a Windows executable")
    offset = struct.unpack_from("<I", data, 0x3C)[0]
    require(data[offset:offset+6] == b"PE\0\0\x64\x86", "Only Windows x64 is supported")
    require(struct.unpack_from("<H", data, offset+24+68)[0] == 2, "Expected a Windows GUI subsystem PE")
    public = (ROOT / "src-tauri/catalog.public.json").read_bytes()
    require(public in data, "Public catalog missing. Never distribute internal builds")
    require(b"https://ai.thelinkfx.com/#catalog" in data, "Incorrect release destination")
    require(b"frame_store_open_promotion" in data, "Catalog command missing")
    require(all(item.get("cost") is None and item.get("usd") is None
                for item in json.loads(public)["items"]), "Public catalog contains costs")
    code = git("rev-parse", "HEAD").decode("ascii").strip()
    source_zip = output / f"{PREFIX}-source.zip"
    binary_zip = output / f"{PREFIX}-win-x64.zip"
    git("archive", "--format=zip", f"--prefix={PREFIX}/", f"--output={source_zip}", code)
    with zipfile.ZipFile(source_zip) as archive:
        require(archive.testzip() is None, "Invalid source archive")
        names = archive.namelist()
        require(f"{PREFIX}/LICENSE" in names, "MIT notice missing")
        require(f"{PREFIX}/src-tauri/catalog.public.json" in names, "Public catalog missing from source")
        require(not any(name.lower().endswith((".pfx", ".p12", ".pem", ".exe", ".env", ".db", ".sqlite"))
                        or any(fragment in name.lower() for fragment in
                               ("/.git/", "/node_modules/", "/outputs/", "/artifacts/", "/.tools/"))
                        for name in names), "Unexpected file in source archive")
    with zipfile.ZipFile(binary_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=7) as archive:
        archive.write(exe, "FrameAI.exe")
        for name in ["LICENSE", "README_ZH.md", "RELEASE_NOTES.md"]:
            archive.write(ROOT / name, name)
        archive.writestr("REVISION.txt", f"{code}\n{sha(exe)}  FrameAI.exe\n")
    with zipfile.ZipFile(binary_zip) as archive:
        require(archive.testzip() is None, "Invalid Windows archive")
        require(archive.read("FrameAI.exe") == data, "The packaged executable changed")
    checksums = "".join(f"{sha(path)}  {path.name}\n" for path in (binary_zip, source_zip))
    (output / "SHA256SUMS.txt").write_bytes(checksums.encode("ascii"))
    print(code)
    print(checksums, end="")


if __name__ == "__main__":
    main()
