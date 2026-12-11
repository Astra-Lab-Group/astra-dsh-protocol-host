#!/usr/bin/env python3
"""Verify the README language pair, or record it with --write.

A pair that goes stale silently is worse than one that never existed, so the
record is the condition: both files are split into their `## ` sections, each
section's content is hashed, and the hashes are compared against the ones in
README.i18n.yaml. Change either side without re-recording and the check fails.

The two languages cannot be compared to each other — their content differs by
construction — so each side is compared against the record instead. That is what
catches drift: someone edits the English README and forgets the Chinese one, and
the Chinese hash stops matching.

usage: check-pairing.py [--write]
"""
import hashlib
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
PAIRS = {"en": REPO / "README.md", "zh": REPO / "README.zh.md"}
RECORD = REPO / "README.i18n.yaml"

SECTION = re.compile(r"^## (.+)$", re.M)


def sections(text: str) -> dict:
    """Split a document into {heading: body} at the second level."""
    matches = list(SECTION.finditer(text))
    out = {}
    for i, m in enumerate(matches):
        start = m.end()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        # The heading line itself is part of the section: renaming a section is
        # a change the record has to see.
        out[m.group(1).strip()] = text[m.start():end].strip()
    return out


def digest(body: str) -> str:
    # Normalised whitespace, so re-wrapping a paragraph is not a content change
    # while a real edit is.
    return hashlib.sha256(" ".join(body.split()).encode("utf-8")).hexdigest()[:16]


def switcher_target(path: Path) -> str | None:
    """The file the language switcher on the first line points at, if any."""
    for line in path.read_text(encoding="utf-8").splitlines()[:8]:
        m = re.search(r"\[[^]]+\]\(([^)]+\.md)\)", line)
        if m:
            return m.group(1)
    return None


def build() -> dict:
    out = {}
    for lang, path in PAIRS.items():
        if not path.is_file():
            sys.exit(f"missing: {path.name}")
        out[lang] = {k: digest(v) for k, v in sections(path.read_text(encoding="utf-8")).items()}
    return out


def render(data: dict) -> str:
    # The two sides never share a heading — Description and 描述 are different
    # strings by construction — so pairing is recorded as the correspondence
    # between them, by position. Without it a check that compared key lists
    # would fail on a pair that is perfectly in step.
    lines = [
        "# README.i18n.yaml — section record for the README language pair.",
        "# Regenerate with: python3 scripts/check-pairing.py --write",
        "# A section's hash changes when its content changes; a heading that is",
        "# renamed changes the pairing below. Either way the check fails until",
        "# re-recorded.",
        "",
        "pairs:",
    ]
    en = list(data["en"])
    zh = list(data["zh"])
    for a, b in zip(en, zh):
        lines.append(f"  - en: {a}")
        lines.append(f"    zh: {b}")
    for lang in sorted(data):
        lines.append(f"{lang}:")
        for heading in data[lang]:
            lines.append(f"  {heading}: {data[lang][heading]}")
        lines.append("")
    return "\n".join(lines)


def parse(text: str) -> dict:
    out, lang, pairs = {}, None, []
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        if line == "pairs:":
            lang = None
            continue
        m = re.match(r"^\s*- en: (.+)$", line)
        if m:
            pairs.append({"en": m.group(1)})
            continue
        m = re.match(r"^\s*zh: (.+)$", line)
        if m and pairs:
            pairs[-1]["zh"] = m.group(1)
            continue
        if re.match(r"^[a-z]+:$", line):
            lang = line[:-1]
            out[lang] = {}
            continue
        m = re.match(r"^\s+(.+): ([0-9a-f]+)$", line)
        if m and lang:
            out[lang][m.group(1)] = m.group(2)
    out["pairs"] = pairs
    return out


def main() -> int:
    built = build()

    if "--write" in sys.argv:
        RECORD.write_text(render(built), encoding="utf-8")
        print(f"recorded {sum(len(v) for v in built.values())} sections in {RECORD.name}")
        return 0

    if not RECORD.is_file():
        sys.exit(f"{RECORD.name} is missing — the pair has no record. "
                 f"Run: python3 {Path(__file__).name} --write")
    recorded = parse(RECORD.read_text(encoding="utf-8"))

    errors = []
    for lang, sections_hashed in built.items():
        have = recorded.get(lang, {})
        for heading, h in sections_hashed.items():
            if heading not in have:
                errors.append(f"{lang}: section {heading!r} is not in the record")
            elif have[heading] != h:
                errors.append(f"{lang}: section {heading!r} changed — re-record with --write")
        for heading in have:
            if heading not in sections_hashed:
                errors.append(f"{lang}: section {heading!r} is in the record but not the file")

    # Pairing is the correspondence by position: the nth English section with the
    # nth Chinese one. The recorded pairs must still match, or a section was
    # added, removed or reordered on one side only.
    if "pairs" not in recorded:
        errors.append("the record has no pairs — re-record with --write")
    else:
        expected = list(zip(list(built["en"]), list(built["zh"])))
        actual = [(p.get("en"), p.get("zh")) for p in recorded["pairs"]]
        if expected != actual:
            errors.append(f"pairing changed: recorded={actual} actual={expected}")

    # The switcher must name the other file of this pair, and that file must
    # exist. A switcher pointing elsewhere reads as a working link and is not.
    other = {"en": "README.zh.md", "zh": "README.md"}
    for lang, path in PAIRS.items():
        target = switcher_target(path)
        if target is None:
            errors.append(f"{lang}: {path.name} has no language switcher in its first lines")
        elif target != other[lang]:
            errors.append(f"{lang}: {path.name} switches to {target}, not {other[lang]}")
        elif not (REPO / target).is_file():
            errors.append(f"{lang}: {path.name} switches to {target}, which does not exist")

    if errors:
        print("\n".join(f"  {e}" for e in errors))
        return 1

    print(f"README pair consistent: {len(built['en'])} sections on both sides")
    return 0


if __name__ == "__main__":
    sys.exit(main())
