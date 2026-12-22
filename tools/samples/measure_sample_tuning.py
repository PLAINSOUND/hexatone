"""Measure the pitch of the Internal Sounds samples and check the tuning in instruments.js.

Each instrument has four samples, nominally at 110, 220, 440 and 880 Hz
(public/sounds/<fileName><Hz>.mp3). The sample engine plays a sample at
target / (nominal * 2^(tuning / 1200)), where tuning lists each sample's measured
deviation in cents. This tool measures those deviations and compares them with
the instrument's `tuning` in src/shared/audio/sample/instruments.js.

Pitch: the sustain from 0.15 s after the level peak (up to 1.5 s, while within 30 dB
of the peak), as the level-weighted mean of harmonics 1-4 (each f_k / k), from a
zero-padded FFT with parabolic peak refinement. Figures for plucked samples with
inharmonic partials or a pitch fall after the attack are good to about 1-2 cents.

Run from the repository root (needs ffmpeg):
  uv run --with numpy --with soundfile python -I tools/samples/measure_sample_tuning.py [--tolerance 0.3]
Exits 1 if any sample's measured deviation differs from instruments.js by more
than the tolerance (cents). Prints the `tuning` arrays to paste for those.
"""
import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf

NOMINAL = (110, 220, 440, 880)
ROOT = Path.cwd()
SOUNDS = ROOT / "public" / "sounds"
INSTRUMENTS = ROOT / "src" / "shared" / "audio" / "sample" / "instruments.js"


def cents(a, b):
    return 1200 * np.log2(a / b)


def peak_near(x, sr, target, width_cents=60):
    n = 1 << 21
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x)), n))
    f = np.fft.rfftfreq(n, 1 / sr)
    lo, hi = target * 2 ** (-width_cents / 1200), target * 2 ** (width_cents / 1200)
    idx = np.nonzero((f >= lo) & (f <= hi))[0]
    i = idx[np.argmax(spec[idx])]
    a, b, c = np.log(spec[i - 1:i + 2] + 1e-20)
    return f[i] + 0.5 * (a - c) / (a - 2 * b + c) * (f[1] - f[0]), 20 * np.log10(spec[i] + 1e-20)


def pitch(x, sr, nominal):
    peaks = [(f / k, db) for k in range(1, 5) for f, db in [peak_near(x, sr, k * nominal)]]
    top = max(db for _, db in peaks)
    strong = [(f, 10 ** (db / 20)) for f, db in peaks if db > top - 30]
    weights = np.array([w for _, w in strong])
    return float(np.exp(np.sum(weights * np.log([f for f, _ in strong])) / weights.sum()))


def measure(path, nominal, workdir):
    wav = Path(workdir) / (path.stem + ".wav")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-acodec", "pcm_f32le", str(wav)], check=True)
    x, sr = sf.read(wav, always_2d=True)
    mono = x.mean(axis=1)
    env = np.sqrt(np.convolve(mono ** 2, np.ones(sr // 100) / (sr // 100), mode="same"))
    peak = int(np.argmax(env))
    above = np.nonzero(env > env[peak] * 10 ** (-30 / 20))[0]
    end = above[-1] if len(above) else len(mono)
    start, stop = peak + int(0.15 * sr), min(end, peak + int(1.65 * sr))
    if stop - start < int(0.3 * sr):
        start, stop = peak, end
    return cents(pitch(mono[start:stop], sr, nominal), nominal)


def declared_tuning():
    """fileName -> tuning list (zeros when absent), read from instruments.js."""
    text = INSTRUMENTS.read_text()
    blocks = re.split(r'(?=fileName:\s*")', text)[1:]
    result = {}
    for block in blocks:
        name = re.match(r'fileName:\s*"([^"]+)"', block).group(1)
        body = block.split("\n      }", 1)[0]
        found = re.search(r"tuning:\s*\[([^\]]*)\]", body)
        result[name] = [float(v) for v in found.group(1).split(",")] if found else [0.0] * 4
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--tolerance", type=float, default=0.3)
    args = parser.parse_args()
    declared = declared_tuning()
    stale = {}
    with tempfile.TemporaryDirectory() as workdir:
        print(f"{'instrument':18s} " + " ".join(f"{hz:>13d}" for hz in NOMINAL) + "   (measured / declared cents)")
        for name in sorted(declared):
            measured = [measure(SOUNDS / f"{name}{hz}.mp3", hz, workdir) for hz in NOMINAL]
            cells = " ".join(f"{m:+6.1f}/{d:+6.1f}" for m, d in zip(measured, declared[name]))
            off = any(abs(m - d) > args.tolerance for m, d in zip(measured, declared[name]))
            print(f"{name:18s} {cells}{'   <- update' if off else ''}")
            if off:
                stale[name] = [round(m, 1) + 0.0 for m in measured]
    for name, values in stale.items():
        print(f'{name}: tuning: [{", ".join(f"{v:.1f}" for v in values)}],')
    sys.exit(1 if stale else 0)


if __name__ == "__main__":
    main()
