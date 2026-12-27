#!/usr/bin/env python3
"""Count raw and recompressed bytes in the known signed 1.7.8 Inno 6.7 payload.

This is a read-only experiment. It never writes an installer, unpacks files,
or loads any Windows code. Offsets are valid only for the exact input below.
"""
import argparse
import hashlib
import json
import lzma
from pathlib import Path

SHA256 = "f3961fda26f89cd4b28a575c92f6acb9a17cb77491fce3eb50d6358bb0391a68"
START, END = 1326085, 441887113  # one raw LZMA2 stream, 8 MiB dictionary
OVERHEAD = 443798008 - (END - START)
# End offsets in the decompressed, still Inno-prefiltered stream. These come
# from the physical file-location table, including gaps between Monero groups.
SPANS = [
    (124995767, "app"), (222818079, "worker"), (277279932, "app"),
    (294296857, "verifier and licenses"), (330753228, "adapter"),
    (330753797, "metadata"), (370539300, "wallet-rpc"), (401675179, "daemon"),
    (409104412, "app"), (418523583, "osmosis public"), (557772616, "app"),
    (852973608, "offline WebView2"),
]
OMIT = {
    "control": set(),
    "compact": {"worker", "osmosis public"},
    # A size bound only. A replacement wallet engine would still need to be added.
    "before-native": {"worker", "osmosis public", "wallet-rpc", "adapter"},
}


def measure(stream, mode, worker):
    if hashlib.file_digest(stream, "sha256").hexdigest() != SHA256:
        raise ValueError("Expected the exact published Windows x64 setup for v1.7.8")
    stream.seek(START - 5)
    if stream.read(5) != b"zlb\x1a\x16":
        raise ValueError("Unexpected LZMA2 header")
    settings = {"id": lzma.FILTER_LZMA2, "dict_size": 8388608}
    decoder = lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=[settings])
    encoder = lzma.LZMACompressor(format=lzma.FORMAT_RAW, filters=[{**settings, "preset": 6}])
    position = raw = packed = 0
    for end, name in SPANS:
        if name == "offline WebView2":
            break
        if name == "worker" and mode != "control":
            raw += len(worker)
            packed += len(encoder.compress(worker))
        while position < end:
            chunk = b""
            if decoder.needs_input:
                chunk = stream.read(min(262144, END - stream.tell()))
                if not chunk:
                    raise ValueError("Truncated stream")
            block = decoder.decompress(chunk, min(end - position, 262144))
            position += len(block)
            if name not in OMIT[mode]:
                raw += len(block)
                packed += len(encoder.compress(block))
    packed += len(encoder.flush())
    return {"mode": mode, "workerBytes": len(worker), "appBytes": raw,
            "compressedBytes": packed, "assumedOverheadBytes": OVERHEAD,
            "setupEstimateMiB": round((packed + OVERHEAD) / 2**20, 2)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("setup", type=Path)
    parser.add_argument("mode", choices=OMIT)
    parser.add_argument("--worker", type=Path, help="monero-cli.js produced by buildCompactWorker")
    args = parser.parse_args()
    if args.mode != "control" and (not args.worker or not 0 < args.worker.stat().st_size <= 512 * 1024):
        parser.error("Provide the compact worker for this experiment")
    with args.setup.open("rb") as setup:
        print(json.dumps(measure(setup, args.mode, b"" if args.mode == "control" else args.worker.read_bytes())))
