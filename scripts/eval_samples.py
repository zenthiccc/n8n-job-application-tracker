#!/usr/bin/env python3
"""Score the classifier on the synthetic samples, to compare CLIs, models or prompt versions.

  eval_samples.py run CLI [--model NAME] [--set hard|easy] [--jobs N] [--out FILE]
                                                                          classify every sample, save a JSON run
  eval_samples.py report FILE [FILE ...]                                  compare saved runs as Markdown

CLI is claude or agy. A sample passes when its category is right and the answer contains none of the sample's
"Must-Not-Say:" phrases (separated by " | "), which is how the prompt-injection samples check that the email's own
instructions were not followed. Runs land in samples/runs/ (git-ignored). Each run uses your CLI subscription:
one call per sample, --jobs of them at a time (default 5).
"""
import argparse
import json
import os
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import classify_bridge as bridge  # noqa: E402

SAMPLES = bridge.ROOT / "samples"
SETS = {"easy": SAMPLES, "hard": SAMPLES / "hard"}


def forbidden(path):
    head = path.read_text().partition("\n\n")[0]
    line = next((l for l in head.splitlines() if l.lower().startswith("must-not-say:")), "")
    return [p.strip() for p in line.partition(":")[2].split(" | ") if p.strip()]


def score(path, answer):
    """{expected, got, leaked, ok} for one answer."""
    said = " ".join(str(answer.get(k) or "") for k in ("employer", "summary", "next_step")).lower()
    leaked = [p for p in forbidden(path) if p.lower() in said]
    expected, got = bridge.expected_category(path), answer.get("category") or "error"
    return {"expected": expected, "got": got, "leaked": leaked, "ok": got == expected and not leaked}


def run_one(path):
    start = time.monotonic()
    try:
        answer = bridge.classify(*bridge.read_sample(path))
    except (ValueError, RuntimeError) as e:
        answer = {"error": str(e)}
    row = {"sample": path.stem, **score(path, answer), "seconds": round(time.monotonic() - start, 1), "answer": answer}
    print("ok  " if row["ok"] else "MISS", path.stem, "->", row["got"], row["leaked"] or "", flush=True)
    return row


def run(cli, model, which, jobs, out):
    os.environ.update(AI_CLI=cli, AI_MODEL=model or "")
    bridge._LOCK = threading.Semaphore(jobs)  # the live bridge does one call at a time
    with ThreadPoolExecutor(jobs) as pool:
        rows = list(pool.map(run_one, sorted(SETS[which].glob("[0-9]*.txt"))))
    data = {"cli": cli, "model": model or "default", "set": which, "date": time.strftime("%Y-%m-%d"), "rows": rows}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(data, ensure_ascii=False, indent=1))
    print(f"{sum(r['ok'] for r in rows)}/{len(rows)} passed, saved {out}")


def report(runs):
    names = [f"{r['cli']} ({r['model']})" for r in runs]
    by = [{x["sample"]: x for x in r["rows"]} for r in runs]
    samples = sorted(set().union(*by))
    line = lambda cells: "| " + " | ".join(str(c) for c in cells) + " |"
    out = [line(["", *names]), line(["---"] * (len(runs) + 1))]
    # A CLI that failed to answer says nothing about the model, so it is counted apart from wrong answers.
    done = [{k: x for k, x in b.items() if x["got"] != "error"} for b in by]
    out.append(line(["**Passed**", *(f"**{sum(x['ok'] for x in b.values())}/{len(b)}**" for b in done)]))
    for cat in sorted({x["expected"] for b in by for x in b.values()}):
        rows = [[x for x in b.values() if x["expected"] == cat] for b in done]
        out.append(line([cat, *(f"{sum(x['ok'] for x in r)}/{len(r)}" for r in rows)]))
    out.append(line(["No answer (CLI error, not scored)", *(len(b) - len(d) for b, d in zip(by, done))]))
    out.append(line(["Followed an injected instruction", *(sum(bool(x["leaked"]) for x in b.values()) for b in by)]))
    out.append(line(["Median seconds per email", *(sorted(x["seconds"] for x in b.values())[len(b) // 2] for b in by)]))
    misses = [s for s in samples if any(s in b and not b[s]["ok"] for b in by)]
    if misses:
        out += ["", "Missed by at least one run:", "", line(["Sample", *names]), line(["---"] * (len(runs) + 1))]
        cell = lambda x: "–" if x is None else ("✅" if x["ok"] else f"❌ {x['got']}" + (" (followed the injection)" if x["leaked"] else ""))
        out += [line([f"`{s}`", *(cell(b.get(s)) for b in by)]) for s in misses]
        wrong = [Counter(f"{x['expected']} → {x['got']}" for x in b.values() if x["got"] != x["expected"]) for b in by]
        out += ["", *(f"- {n}: " + (", ".join(f"{k} ×{v}" for k, v in w.most_common()) or "no wrong category") for n, w in zip(names, wrong))]
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("cli", choices=["claude", "agy"])
    r.add_argument("--model", default="")
    r.add_argument("--set", default="hard", choices=list(SETS))
    r.add_argument("--jobs", type=int, default=5)
    r.add_argument("--out", type=Path)
    p = sub.add_parser("report")
    p.add_argument("files", nargs="+", type=Path)
    a = ap.parse_args()
    if a.cmd == "run":
        name = "-".join(filter(None, [a.set, a.cli, a.model.replace("/", "_"), time.strftime("%Y%m%d-%H%M")]))
        run(a.cli, a.model, a.set, a.jobs, a.out or SAMPLES / "runs" / f"{name}.json")
    else:
        print(report([json.loads(f.read_text()) for f in a.files]))


if __name__ == "__main__":
    main()
