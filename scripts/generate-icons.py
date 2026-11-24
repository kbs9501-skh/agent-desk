#!/usr/bin/env python3
"""Draw the original Agent Desk window icon. A leather desk edge, paper, and a vermilion stamp."""

import struct
import zlib
from pathlib import Path

LEATHER = (36, 48, 40, 255)
PAPER = (243, 236, 223, 255)
STAMP = (198, 83, 42, 255)
BRASS = (166, 132, 70, 255)


def pixel(x: int, y: int, size: int) -> tuple[int, int, int, int]:
    margin = max(1, size // 16)
    if x < margin or y < margin or x >= size - margin or y >= size - margin:
        return LEATHER
    inner = size - margin * 2
    ix = x - margin
    iy = y - margin
    if ix < inner // 5:
        return LEATHER
    if iy < max(2, size // 14):
        return BRASS
    if ix > inner * 3 // 4 and iy < inner * 2 // 5 and ix < inner * 9 // 10 and iy > inner // 8:
        return STAMP
    return PAPER


def write_png(path: Path, size: int) -> bytes:
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            raw.extend(pixel(x, y, size))
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)
    return png


def write_ico(path: Path, images: list[tuple[int, bytes]]) -> None:
    count = len(images)
    header = struct.pack("<HHH", 0, 1, count)
    directory = b""
    blobs = b""
    offset = 6 + 16 * count
    for size, blob in images:
        width = 0 if size >= 256 else size
        height = 0 if size >= 256 else size
        directory += struct.pack("<BBBBHHII", width, height, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
        blobs += blob
    path.write_bytes(header + directory + blobs)


def main() -> None:
    root = Path(__file__).resolve().parents[1] / "src-tauri" / "icons"
    root.mkdir(parents=True, exist_ok=True)
    png32 = write_png(root / "32x32.png", 32)
    write_png(root / "128x128.png", 128)
    png256 = write_png(root / "128x128@2x.png", 256)
    write_ico(root / "icon.ico", [(32, png32), (128, write_png(root / "128x128.png", 128)), (256, png256)])


if __name__ == "__main__":
    main()
