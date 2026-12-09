#!/usr/bin/env python3
"""
Builds the official Lityx 128x128 PNG extension icon (matching assets/lityx-logo.svg)
and packages vscode-lityx/ into a valid OPC-compliant .vsix archive (v2.0.0)
with bundled cross-platform `lityx` and `lx` CLI commands.
"""

import struct
import zlib
import zipfile
from pathlib import Path


def point_in_poly(x: float, y: float, poly: list[tuple[float, float]]) -> bool:
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi + 1e-12) + xi):
            inside = not inside
        j = i
    return inside


def inside_rounded_rect(x: float, y: float, x0: float, y0: float, w: float, h: float, r: float) -> bool:
    if x < x0 or x > x0 + w or y < y0 or y > y0 + h:
        return False
    cx = min(max(x, x0 + r), x0 + w - r)
    cy = min(max(y, y0 + r), y0 + h - r)
    dx = x - cx
    dy = y - cy
    return (dx * dx + dy * dy) <= r * r


def render_lityx_icon_png(out_path: Path, size: int = 128) -> None:
    l_poly = [(28, 26), (44, 26), (44, 86), (78, 86), (72, 100), (28, 100)]
    x1_poly = [(56, 34), (72, 34), (102, 94), (86, 94)]
    x2_poly = [(86, 34), (102, 34), (72, 94), (56, 94)]
    notch_outer = [(79, 56), (86, 64), (79, 72), (72, 64)]
    notch_inner = [(79, 59), (83, 64), (79, 69), (75, 64)]

    samples = (0.125, 0.375, 0.625, 0.875)
    raw_rows = bytearray()

    for py in range(size):
        raw_rows.append(0)
        for px in range(size):
            r_acc = g_acc = b_acc = a_acc = 0.0
            for sy in samples:
                for sx in samples:
                    x = px + sx
                    y = py + sy
                    if not inside_rounded_rect(x, y, 6, 6, 116, 116, 22):
                        continue
                    cr, cg, cb, ca = 11.0, 14.0, 20.0, 255.0
                    if not inside_rounded_rect(x, y, 8, 8, 112, 112, 20):
                        cr, cg, cb = 30.0, 41.0, 59.0
                    if point_in_poly(x, y, l_poly):
                        t = (x + y) / 256.0
                        cr = 244.0 * (1 - t) + 220.0 * t
                        cg = 63.0 * (1 - t) + 38.0 * t
                        cb = 94.0 * (1 - t) + 38.0 * t
                    if point_in_poly(x, y, x1_poly):
                        cr, cg, cb = 241.0, 245.0, 249.0
                    if point_in_poly(x, y, x2_poly):
                        cr, cg, cb = 239.0, 68.0, 68.0
                    if point_in_poly(x, y, notch_outer):
                        cr, cg, cb = 11.0, 14.0, 20.0
                    if point_in_poly(x, y, notch_inner):
                        cr, cg, cb = 248.0, 250.0, 252.0

                    r_acc += cr
                    g_acc += cg
                    b_acc += cb
                    a_acc += ca

            inv = 1.0 / 16.0
            raw_rows.extend([
                int(min(255, r_acc * inv)),
                int(min(255, g_acc * inv)),
                int(min(255, b_acc * inv)),
                int(min(255, a_acc * inv)),
            ])

    def png_chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    png_bytes = b"\x89PNG\r\n\x1a\n" + png_chunk(b"IHDR", ihdr) + png_chunk(b"IDAT", idat) + png_chunk(b"IEND", b"")

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(png_bytes)


def write_zip_file(zf: zipfile.ZipFile, src: Path, arcname: str, executable: bool = False) -> None:
    data = src.read_bytes()
    info = zipfile.ZipInfo(arcname)
    info.compress_type = zipfile.ZIP_DEFLATED
    mode = 0o755 if executable else 0o644
    info.external_attr = (0o100000 | mode) << 16
    zf.writestr(info, data)


def build_vsix(ext_dir: Path, vsix_path: Path) -> None:
    content_types = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".html" ContentType="text/html" />
  <Default Extension=".cmd" ContentType="text/plain" />
  <Default Extension=".svg" ContentType="image/svg+xml" />
  <Default Extension=".png" ContentType="image/png" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".code-snippets" ContentType="application/json" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
  <Default Extension=".hpp" ContentType="text/plain" />
  <Default Extension=".cpp" ContentType="text/plain" />
  <Default Extension=".lx" ContentType="text/plain" />
  <Default Extension=".toml" ContentType="text/plain" />
</Types>
"""

    vsix_manifest = """<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="lityx" Version="2.0.0" Publisher="lityx-lang" />
    <DisplayName>Lityx Language Support</DisplayName>
    <Description xml:space="preserve">Official Lityx (.lx) language support: bundled lityx/lx CLI, JIT runtime, 2D game engine, TCP/UDP/HTTP &amp; HMAC remote RPC, hardware/OS/PNG/AI runtime, and package diagnostics.</Description>
    <Tags>lityx,llvm,systems,ai,game2d,networking,programming-language</Tags>
    <Categories>Programming Languages,Themes,Snippets</Categories>
    <Icon>extension/images/lityx-icon.png</Icon>
    <License>extension/LICENSE</License>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" Version="[1.80.0,)" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true" />
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/images/lityx-icon.png" Addressable="true" />
  </Assets>
</PackageManifest>
"""

    files = [
        ("package.json", False),
        ("README.md", False),
        ("extension.js", False),
        ("language-configuration.json", False),
        ("images/lityx-icon.png", False),
        ("icons/lityx-file.svg", False),
        ("icons/lityx-ai-file.svg", False),
        ("icons/folder.svg", False),
        ("icons/folder-open.svg", False),
        ("icons/lityx-icon-theme.json", False),
        ("syntaxes/lityx.tmLanguage.json", False),
        ("themes/lityx-obsidian-theme.json", False),
        ("snippets/lityx.code-snippets", False),
        ("cli/lityx-cli.js", False),
        ("cli/lityx-runtime.js", False),
        ("cli/lityx-studio.js", False),
        ("cli/lityx-io-worker.js", False),
        ("cli/lai-studio.html", False),
        ("bin/lityx", True),
        ("bin/lx", True),
        ("bin/lityx.cmd", True),
        ("bin/lx.cmd", True),
    ]

    root_dir = ext_dir.parent
    runtime_files = [
        ("runtime/lityx_ai.hpp", "extension/runtime/lityx_ai.hpp"),
        ("runtime/lityx_knowledge_packs.hpp", "extension/runtime/lityx_knowledge_packs.hpp"),
        ("runtime/lityx_ai.cpp", "extension/runtime/lityx_ai.cpp"),
        ("runtime/lityx_ai_main.cpp", "extension/runtime/lityx_ai_main.cpp"),
        ("runtime/lityx_rt.hpp", "extension/runtime/lityx_rt.hpp"),
        ("runtime/lityx_rt.cpp", "extension/runtime/lityx_rt.cpp"),
        ("stdlib/lityx.toml", "extension/stdlib/lityx.toml"),
    ]
    stdlib_dir = root_dir / "stdlib" / "std"
    if stdlib_dir.exists():
        for lx_file in sorted(stdlib_dir.glob("*.lx")):
            runtime_files.append((f"stdlib/std/{lx_file.name}", f"extension/stdlib/std/{lx_file.name}"))

    with zipfile.ZipFile(vsix_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types)
        zf.writestr("extension.vsixmanifest", vsix_manifest)
        for rel, is_exec in files:
            write_zip_file(zf, ext_dir / rel, f"extension/{rel}", executable=is_exec)
        for src_rel, arc in runtime_files:
            src_p = root_dir / src_rel
            if src_p.exists():
                write_zip_file(zf, src_p, arc, executable=False)


if __name__ == "__main__":
    root = Path(__file__).resolve().parent.parent
    ext_dir = root / "vscode-lityx"
    render_lityx_icon_png(ext_dir / "images" / "lityx-icon.png", size=128)
    for old_name in ("lityx-1.0.0.vsix", "lityx-1.0.1.vsix"):
        p = ext_dir / old_name
        if p.exists():
            p.unlink()
    vsix_out = ext_dir / "lityx-2.0.0.vsix"
    build_vsix(ext_dir, vsix_out)
    print(f"Packaged VSIX: {vsix_out} ({vsix_out.stat().st_size} bytes)")
