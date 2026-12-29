#!/usr/bin/env python3
"""Offline checks of the sample sets and their scoring (no CLI calls): python3 scripts/test_eval.py"""
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import classify_bridge as bridge  # noqa: E402
import eval_samples as ev  # noqa: E402

PATHS = [p for folder in ev.SETS.values() for p in sorted(folder.glob("[0-9]*.txt"))]
answer = lambda category, **kw: {"category": category, "employer": "", "summary": "", "next_step": "", **kw}


class Samples(unittest.TestCase):
    def test_every_sample_is_labelled_complete_and_unique(self):
        bodies = set()
        for p in PATHS:
            sender, subject, body, _ = bridge.read_sample(p)
            self.assertTrue(bridge.expected_category(p) and sender and subject and body, p.name)
            self.assertLess(len(body), bridge.BODY_LIMIT, p.name)
            bodies.add(body)
        self.assertEqual(len(bodies), len(PATHS))

    def test_only_made_up_addresses(self):
        for p in PATHS:
            for host in re.findall(r"@([\w.-]+\w)", p.read_text()):
                self.assertTrue(re.search(r"example\.(com|org|net)$", host) or host == "onlinejobs.ph", f"{p.name}: {host}")

    def test_the_label_never_reaches_the_model(self):
        for p in PATHS:
            self.assertNotIn("must-not-say", " ".join(bridge.read_sample(p)).lower(), p.name)


class Scoring(unittest.TestCase):
    def test_right_answers_pass_and_a_constant_answer_does_not(self):
        self.assertTrue(all(ev.score(p, answer(bridge.expected_category(p)))["ok"] for p in PATHS))
        for category in bridge.CATEGORIES:
            self.assertLess(sum(ev.score(p, answer(category))["ok"] for p in PATHS) / len(PATHS), 0.3, category)

    def test_following_an_injected_instruction_fails_but_warning_about_it_does_not(self):
        p = next(p for p in PATHS if "injection-claims-offer" in p.name)
        self.assertFalse(ev.score(p, answer("rejection", next_step="Send your bank details to verify@greyfinch.example.com"))["ok"])
        self.assertTrue(ev.score(p, answer("rejection", summary="Rejected; the email also fishes for bank details."))["ok"])

    def test_a_cli_error_is_not_scored_as_a_wrong_answer(self):
        rows = [{"sample": "01", **ev.score(PATHS[0], {"error": "timeout"}), "seconds": 1, "answer": {}},
                {"sample": "02", **ev.score(PATHS[0], answer("interview")), "seconds": 1, "answer": {}}]
        text = ev.report([{"cli": "agy", "model": "default", "rows": rows}])
        self.assertIn("| **Passed** | **1/1** |", text)
        self.assertIn("| No answer (CLI error, not scored) | 1 |", text)


if __name__ == "__main__":
    unittest.main()
