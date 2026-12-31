#!/usr/bin/env python3
"""Hash what builds the Electrobun devkit: the Makefile's devkit rules and a workflow's devkit job.

CI uses it as the cache key. A missing marker stops the build instead of reusing a stale devkit.
"""
import hashlib
from pathlib import Path
import re
import sys


def between(text, start, end):
    if text.count(start) != 1 or end not in text.split(start)[1]:
        sys.exit(f"devkit recipe marker missing: {start.strip()!r} .. {end.strip()!r}")
    return text.split(start)[1].split(end)[0]


def recipe(makefile, workflow):
    # The variables above the rules, e.g. ELECTROBUN_DEVKIT_KEY and the macOS floor.
    variables = re.findall(r"^(?:ELECTROBUN_|HUTCH_|MACOS_DEPLOYMENT_).*", makefile, re.M)
    parts = [*variables, between(makefile, "\n# --- Electrobun 2.x devkit ---\n", "\n# --- Vault ---\n"),
             between(workflow, "\nenv:\n", "\njobs:\n"),
             re.split(r"\n  \w[\w-]*:\n", workflow.split("\n  devkit:\n")[1])[0]]
    return hashlib.sha256("\0".join(parts).encode()).hexdigest()


if __name__ == "__main__":
    print(recipe(Path("Makefile").read_text(), Path(sys.argv[1]).read_text()))
