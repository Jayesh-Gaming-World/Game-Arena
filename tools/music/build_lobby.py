"""Soft hotel-lounge tracks for the lobby playlist, synthesised from scratch (no samples).

Run: python3 tools/music/build_lobby.py   (needs numpy and ffmpeg)
"""
import os
import subprocess
import wave

import numpy as np

RATE = 32000
OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "client", "assets", "lobby"))
rng = np.random.default_rng(5)

NOTES = {"C": 0, "C#": 1, "Db": 1, "D": 2, "Eb": 3, "E": 4, "F": 5, "F#": 6, "Gb": 6, "G": 7, "Ab": 8, "A": 9, "Bb": 10, "B": 11}
CHORDS = {
    "maj7": (0, 4, 7, 11), "maj9": (0, 4, 7, 11, 14), "6": (0, 4, 7, 9), "m7": (0, 3, 7, 10), "m9": (0, 3, 7, 10, 14),
    "7": (0, 4, 7, 10), "9": (0, 4, 7, 10, 14), "13": (0, 4, 10, 14, 21), "m7b5": (0, 3, 6, 10), "7b9": (0, 4, 7, 10, 13),
}


def midi(name, octave):
    return 12 * (octave + 1) + NOTES[name]


def hz(note):
    return 440.0 * 2 ** ((note - 69) / 12)


def times(seconds):
    return np.arange(int(seconds * RATE)) / RATE


def envelope(t, attack, decay, held, release=0.09):
    env = np.minimum(1.0, t / attack) * np.exp(-np.maximum(0, t - attack) / decay)
    return env * np.clip((held + release - t) / release, 0, 1)


# ---- instruments: each returns a mono note

def rhodes(note, held):
    t = times(held + 0.5)
    f = hz(note)
    index = 1.6 * np.exp(-t / 0.5) + 0.25
    tone = np.sin(2 * np.pi * f * t + index * np.sin(2 * np.pi * f * t))
    tine = 0.12 * np.sin(2 * np.pi * f * 7.1 * t) * np.exp(-t / 0.06)
    tremolo = 1 + 0.12 * np.sin(2 * np.pi * 4.6 * t)
    return (tone + tine) * tremolo * envelope(t, 0.008, 1.7, held, 0.4)


def piano(note, held):
    t = times(held + 0.8)
    f = hz(note)
    tone = sum(a * np.sin(2 * np.pi * f * k * (1 + 0.0004 * k * k) * t) * np.exp(-t * k * 0.55) for k, a in ((1, 1.0), (2, 0.42), (3, 0.18), (4, 0.09), (5, 0.04)))
    return tone * envelope(t, 0.006, 2.2, held, 0.7)


def vibes(note, held):
    t = times(held + 1.2)
    f = hz(note)
    tone = np.sin(2 * np.pi * f * t) + 0.28 * np.sin(2 * np.pi * f * 3.98 * t) * np.exp(-t / 0.25) + 0.08 * np.sin(2 * np.pi * f * 9.9 * t) * np.exp(-t / 0.08)
    return tone * (1 + 0.22 * np.sin(2 * np.pi * 5.2 * t)) * envelope(t, 0.004, 1.5, held, 1.1)


def guitar(note, held):
    """Nylon string: a Karplus-Strong pluck."""
    f = hz(note)
    period = int(round(RATE / f))
    length = int((held + 0.4) * RATE)
    burst = rng.uniform(-1, 1, period)
    for _ in range(3):
        burst = 0.5 * (burst + np.roll(burst, 1))
    out = np.zeros(length)
    block = burst - burst.mean()
    for start in range(0, length, period):
        end = min(length, start + period)
        out[start:end] = block[: end - start]
        block = 0.4975 * (block + np.roll(block, 1))
    t = times(held + 0.4)[:length]
    return out * envelope(t, 0.003, 1.4, held, 0.3) * 1.8


def flute(note, held):
    t = times(held + 0.2)
    f = hz(note)
    vibrato = 0.004 * np.minimum(1, t / 0.5) * np.sin(2 * np.pi * 5.0 * t)
    phase = 2 * np.pi * f * np.cumsum(1 + vibrato) / RATE
    breath = np.convolve(rng.uniform(-1, 1, len(t)), np.ones(9) / 9, "same") * 0.09
    return (np.sin(phase) + 0.14 * np.sin(2 * phase) + 0.04 * np.sin(3 * phase) + breath) * envelope(t, 0.07, 6.0, held, 0.18)


def bass(note, held):
    t = times(held + 0.15)
    f = hz(note)
    tone = np.sin(2 * np.pi * f * t) + 0.35 * np.sin(4 * np.pi * f * t) * np.exp(-t / 0.25) + 0.12 * np.sin(6 * np.pi * f * t) * np.exp(-t / 0.12)
    return tone * envelope(t, 0.012, 0.9, held, 0.12)


def pad(note, held):
    t = times(held + 1.0)
    f = hz(note)
    tone = sum(np.sin(2 * np.pi * f * d * t) for d in (0.997, 1.0, 1.003)) / 3
    return (tone + 0.15 * np.sin(4 * np.pi * f * t)) * np.minimum(1, t / 0.9) * np.clip((held + 1.0 - t) / 1.0, 0, 1)


def noise_hit(seconds, attack, decay, smooth, bright):
    t = times(seconds)
    n = rng.uniform(-1, 1, len(t))
    low = np.convolve(n, np.ones(smooth) / smooth, "same")
    body = n - low if bright else low
    return body * np.minimum(1, t / attack) * np.exp(-t / decay)


def brush():
    return noise_hit(0.3, 0.05, 0.08, 6, True)


def ride():
    t = times(0.7)
    shimmer = sum(np.sin(2 * np.pi * f * t) for f in (3520, 4810, 6230, 7450)) / 4
    return (noise_hit(0.7, 0.002, 0.2, 3, True) * 0.6 + shimmer * np.exp(-t / 0.25) * 0.4)


def shaker():
    return noise_hit(0.09, 0.02, 0.025, 4, True)


def rim():
    t = times(0.08)
    return np.sin(2 * np.pi * 1700 * t) * np.exp(-t / 0.012) + noise_hit(0.08, 0.001, 0.008, 3, True) * 0.5


def kick():
    t = times(0.22)
    return np.sin(2 * np.pi * (48 * t + 30 * 0.03 * (1 - np.exp(-t / 0.03)))) * np.exp(-t / 0.08)


class Track:
    def __init__(self, seconds):
        self.mix = np.zeros((int((seconds + 4) * RATE), 2))
        self.send = np.zeros(int((seconds + 4) * RATE))

    def add(self, when, sound, gain, pan=0.0, reverb=0.3):
        start = max(0, int((when + rng.normal(0, 0.006)) * RATE))
        end = min(len(self.send), start + len(sound))
        piece = sound[: end - start] * gain * rng.uniform(0.9, 1.08)
        angle = (pan + 1) * np.pi / 4
        self.mix[start:end, 0] += piece * np.cos(angle)
        self.mix[start:end, 1] += piece * np.sin(angle)
        self.send[start:end] += piece * reverb

    def save(self, name, seconds):
        size = int(2.4 * RATE)
        t = np.arange(size) / RATE
        n = len(self.send) + size
        wet = np.zeros((len(self.send), 2))
        for side in range(2):
            ir = np.random.default_rng(20 + side).uniform(-1, 1, size) * np.exp(-t / 0.55)
            ir = np.convolve(ir, np.ones(7) / 7, "same")
            ir[: int(0.018 * RATE)] = 0
            ir /= np.sqrt((ir ** 2).sum())
            wet[:, side] = np.fft.irfft(np.fft.rfft(self.send, n) * np.fft.rfft(ir, n), n)[: len(self.send)]
        out = self.mix + wet * 0.55
        out = out[: int((seconds + 2.5) * RATE)]
        for side in range(2):  # take the edge off, as if heard across a lobby
            spectrum = np.fft.rfft(out[:, side])
            f = np.fft.rfftfreq(len(out), 1 / RATE)
            spectrum *= 1 / np.sqrt(1 + (f / 6500) ** 4) * (f / np.sqrt(f * f + 45 ** 2))
            out[:, side] = np.fft.irfft(spectrum, len(out))
        fade_in, fade_out = int(0.4 * RATE), int(3.0 * RATE)
        out[:fade_in] *= np.linspace(0, 1, fade_in)[:, None]
        out[-fade_out:] *= np.linspace(1, 0, fade_out)[:, None]
        out *= TARGET_RMS / np.sqrt((out ** 2).mean())
        out = np.tanh(out / 0.9) * 0.9
        wav = os.path.join(OUT, name + ".wav")
        with wave.open(wav, "wb") as file:
            file.setnchannels(2)
            file.setsampwidth(2)
            file.setframerate(RATE)
            file.writeframes((out * 32767).astype("<i2").tobytes())
        # Match the original lobby loop's loudness (-24 LUFS); RMS matching alone left these ~3 LU louder.
        gain = LOUDNESS_GAIN_DB.get(name, 0.0)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", wav, "-af", f"volume={gain}dB", "-b:a", "128k",
                        os.path.join(OUT, name + ".mp3")], check=True)
        os.remove(wav)


def original_rms():
    path = os.path.join(OUT, "..", "lobby-lounge.mp3")
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", path, "-f", "f32le", "-ac", "1", "-"], capture_output=True, check=True).stdout
    return float(np.sqrt((np.frombuffer(raw, "<f4") ** 2).mean()))


def voicing(root, quality, low=55):
    """Rootless-ish voicing placed just above 'low'."""
    steps = CHORDS[quality][1:] if len(CHORDS[quality]) > 3 else CHORDS[quality]
    notes = []
    for step in steps:
        n = NOTES[root] + step
        while n < low:
            n += 12
        while n >= low + 14:
            n -= 12
        notes.append(n)
    return sorted(set(notes))


def melody(track, start, beat, bars, per_bar, instrument, gain, low, swing, pan, density, reverb=0.45):
    """A calm line that lands on chord tones and moves by small steps."""
    last = low + 7
    for index, (root, quality) in enumerate(bars):
        tones = [n for n in range(low, low + 20) if (n - NOTES[root]) % 12 in {s % 12 for s in CHORDS[quality]}]
        slot = 0.0
        phrase_rest = index % 4 == 3
        while slot < per_bar:
            length = rng.choice([0.5, 1, 1.5, 2], p=[0.3, 0.38, 0.18, 0.14])
            length = min(length, per_bar - slot)
            if rng.random() < density and not (phrase_rest and slot >= per_bar / 2):
                near = sorted(tones, key=lambda n: abs(n - last))[:4]
                last = int(rng.choice(near, p=[0.2, 0.4, 0.25, 0.15] if len(near) == 4 else None))
                when = slot + (swing if (slot % 1) == 0.5 else 0)
                track.add(start + (index * per_bar + when) * beat, instrument(last, length * beat * 0.95), gain, pan, reverb)
            slot += length


def jazz(name, tempo, bars, lead, lead_gain, seed, comp=rhodes):
    global rng
    rng = np.random.default_rng(seed)
    beat = 60 / tempo
    seconds = len(bars) * 4 * beat
    track = Track(seconds)
    for index, (root, quality) in enumerate(bars):
        at = index * 4 * beat
        for push, held, strength in ((0.0, 1.4, 1.0), (1.66, 1.6, 0.75)):
            for k, note in enumerate(voicing(root, quality)):
                track.add(at + push * beat + k * 0.012, comp(note, held * beat), 0.085 * strength, -0.3 + k * 0.1, 0.35)
        base = 36 + NOTES[root] if NOTES[root] < 8 else 24 + NOTES[root]
        following = bars[(index + 1) % len(bars)][0]
        target = 36 + NOTES[following] if NOTES[following] < 8 else 24 + NOTES[following]
        third, fifth = CHORDS[quality][1], CHORDS[quality][2]
        for k, note in enumerate((base, base + third, base + fifth, target + (1 if rng.random() < 0.5 else -1))):
            track.add(at + k * beat, bass(note, beat * 0.9), 0.26, 0.05, 0.08)
        for k in range(4):
            track.add(at + k * beat, ride(), 0.028, 0.35, 0.3)
            if k % 2:
                track.add(at + (k + 0.66) * beat, ride(), 0.018, 0.35, 0.3)
                track.add(at + k * beat, brush(), 0.085, -0.2, 0.3)
    melody(track, 0, beat, bars, 4, lead, lead_gain, 69, 0.16, 0.25, 0.82)
    track.save(name, seconds)


def bossa(name, tempo, bars, seed):
    global rng
    rng = np.random.default_rng(seed)
    beat = 60 / tempo
    seconds = len(bars) * 4 * beat
    track = Track(seconds)
    for index, (root, quality) in enumerate(bars):
        at = index * 4 * beat
        pattern = (0, 1.5, 3.0) if index % 2 == 0 else (1.0, 2.5)
        for push in pattern:
            for k, note in enumerate(voicing(root, quality, 52)):
                track.add(at + push * beat + k * 0.018, guitar(note, beat * 0.9), 0.11, -0.35, 0.3)
        base = 36 + NOTES[root] if NOTES[root] < 8 else 24 + NOTES[root]
        for push, note, held in ((0, base, 1.4), (1.5, base + 7, 0.45), (2, base + 7, 1.4), (3.5, base, 0.45)):
            track.add(at + push * beat, bass(note, held * beat), 0.24, 0.05, 0.08)
        for k in range(8):
            track.add(at + k * 0.5 * beat, shaker(), 0.05 if k % 2 else 0.028, 0.4, 0.2)
        for push in (0, 1.5, 3) if index % 2 == 0 else (1, 2.5):
            track.add(at + push * beat, rim(), 0.05, 0.2, 0.35)
        for push in (0, 2):
            track.add(at + push * beat, kick(), 0.14, 0.0, 0.05)
    melody(track, 0, beat, bars, 4, flute, 0.12, 72, 0.0, 0.2, 0.8, 0.55)
    track.save(name, seconds)


def waltz(name, tempo, bars, seed):
    global rng
    rng = np.random.default_rng(seed)
    beat = 60 / tempo
    seconds = len(bars) * 3 * beat
    track = Track(seconds)
    for index, (root, quality) in enumerate(bars):
        at = index * 3 * beat
        base = 36 + NOTES[root] if NOTES[root] < 8 else 24 + NOTES[root]
        track.add(at, bass(base, beat * 2.6), 0.24, 0.0, 0.1)
        for push in (1, 2):
            for k, note in enumerate(voicing(root, quality)):
                track.add(at + push * beat + k * 0.01, piano(note, beat * 0.8), 0.07, -0.3, 0.4)
        for note in voicing(root, quality, 57)[:3]:
            track.add(at, pad(note, beat * 3), 0.022, 0.0, 0.6)
        track.add(at + beat, brush(), 0.05, -0.15, 0.3)
        track.add(at + 2 * beat, brush(), 0.04, 0.15, 0.3)
    melody(track, 0, beat, bars, 3, vibes, 0.13, 70, 0.0, 0.25, 0.85, 0.55)
    track.save(name, seconds)


def nocturne(name, tempo, bars, seed):
    global rng
    rng = np.random.default_rng(seed)
    beat = 60 / tempo
    seconds = len(bars) * 4 * beat
    track = Track(seconds)
    for index, (root, quality) in enumerate(bars):
        at = index * 4 * beat
        notes = voicing(root, quality, 52)
        base = 36 + NOTES[root] if NOTES[root] < 8 else 24 + NOTES[root]
        track.add(at, bass(base, beat * 3.6), 0.17, 0.0, 0.2)
        arpeggio = [base + 12] + notes + notes[::-1][1:]
        for k in range(8):
            track.add(at + k * 0.5 * beat, piano(arpeggio[k % len(arpeggio)], beat * 1.6), 0.085, -0.25, 0.45)
        for note in notes:
            track.add(at, pad(note, beat * 4), 0.028, 0.1, 0.6)
    melody(track, 0, beat, bars, 4, piano, 0.12, 72, 0.0, 0.3, 0.7, 0.6)
    track.save(name, seconds)


def progression(text, times_over=1):
    bars = []
    for chord in text.split():
        root = chord[:2] if len(chord) > 1 and chord[1] in "#b" else chord[:1]
        bars.append((root, chord[len(root):]))
    return bars * times_over


LOUDNESS_GAIN_DB = {"velvet-lounge": -2.4, "rooftop-bossa": -3.0, "fireside-waltz": -2.9, "snowfall-nocturne": -3.1,
                   "midnight-concierge": -2.5}

os.makedirs(OUT, exist_ok=True)
TARGET_RMS = original_rms()
jazz("velvet-lounge", 92, progression("Fmaj9 Dm9 Gm9 C13 Am7 D7b9 Gm9 C13 Bbmaj7 Bbm7 Am7 D7b9 Gm9 C13 Fmaj9 C13", 2)[:28], vibes, 0.11, 11)
bossa("rooftop-bossa", 124, progression("Dm9 G13 Cmaj9 A7b9 Dm9 G13 Em7 A7b9 Fmaj7 Fm7 Em7 A7b9 Dm9 G13 Cmaj9 A7b9", 2), 23)
waltz("fireside-waltz", 104, progression("Gmaj7 Em9 Am9 D13 Bm7 E7b9 Am9 D13 Cmaj7 Cm7 Bm7 E7b9 Am9 D13 Gmaj7 D13", 2), 37)
nocturne("snowfall-nocturne", 72, progression("Ebmaj7 Cm9 Abmaj7 Bb13 Gm7 Cm9 Fm9 Bb13 Abmaj7 Gm7 Fm9 Bb13 Ebmaj7 Abmaj7 Fm9 Bb13 Ebmaj7 Ebmaj7"), 41)
jazz("midnight-concierge", 76, progression("Cm9 Fm9 Bb13 Ebmaj7 Abmaj7 Dm7b5 G7b9 Cm9 Fm9 Bb13 Ebmaj7 Abmaj7 Dm7b5 G7b9 Cm9 G7b9"), piano, 0.12, 53)
