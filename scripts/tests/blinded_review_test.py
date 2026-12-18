import csv
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest


module = importlib.util.spec_from_file_location(
    "blinded_review", Path(__file__).resolve().parents[1] / "eval/blinded_review.py"
)
review = importlib.util.module_from_spec(module)
module.loader.exec_module(review)


class BlindedReviewTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.packet = self.root / "packet.json"
        rows = [
            {
                "id": key, "scenario": "synthetic-case", "trajectory": [{
                    "index": 0, "role": "assistant", "content": "Synthetic conclusion",
                    "structured": {"action": "stop_and_conclude"},
                }],
            }
            for key in ("opaque-a", "opaque-b")
        ]
        self.packet.write_text(json.dumps(rows), encoding="utf8")
        self.rows = [
            {
                "trajectory_id": key, "scenario": "synthetic-case", "semantic_pass": "yes",
                "material_unsupported_claim": "no", "material_regression": "no",
                "literal_only_issue": "no", "case_specific_result": "pass",
                "turn_or_field": "final conclusion", "source_and_principal_reason": "Synthetic source.",
            }
            for key in ("opaque-a", "opaque-b")
        ]
        self.one = self.root / "one.json"
        self.two = self.root / "two.json"
        self.lock = self.root / "locked.json"

    def write_sheet(self, name, rows, fields=review.LABEL_FIELDS):
        path = self.root / name
        with path.open("w", newline="", encoding="utf8") as file:
            writer = csv.DictWriter(file, fieldnames=fields)
            writer.writeheader()
            writer.writerows(rows)
        return path

    def execute(self, command, args):
        return review.execute(review.parser().parse_args([command, "--packet", str(self.packet), *args]))

    def freeze(self, path, reviewer, rows=None, attest=True):
        sheet = self.write_sheet(f"{path.stem}.csv", self.rows if rows is None else rows)
        args = ["--labels", str(sheet), "--reviewer", reviewer, "--out", str(path)]
        if attest:
            args.append("--attest-human-independent-blinded")
        return self.execute("freeze", args)

    def review_args(self):
        return ["--review-one", str(self.one), "--review-two", str(self.two)]

    def submit_lock(self, sheet, attest=True):
        names = [json.loads(path.read_bytes())["reviewer"] for path in (self.one, self.two)]
        approval = self.root / "attestations.json"
        approval.write_text(json.dumps({
            "packet_sha256": review.digest(self.packet.read_bytes()),
            "review_sha256": [review.digest(path.read_bytes()) for path in (self.one, self.two)],
            "reviewers": names,
            "reconciled_labels_sha256": review.digest(sheet.read_bytes()) if attest else "incorrect",
            "both_reviewers_attest_reconciled_while_blinded": True,
        }), encoding="utf8")
        return self.execute("lock", [
            *self.review_args(), "--labels", str(sheet), "--attestations", str(approval), "--out", str(self.lock),
        ])

    def reconcile_sheet(self, reason=""):
        return self.write_sheet(
            "final.csv",
            [dict(row, reconciliation_reason=reason) for row in self.rows],
            review.RECONCILED_FIELDS,
        )

    def test_freeze_needs_human_attestation_and_every_opaque_id(self):
        with self.assertRaisesRegex(ValueError, "human reviewer"):
            self.freeze(self.one, "Test identity one", attest=False)
        with self.assertRaisesRegex(ValueError, "every blinded trajectory"):
            self.freeze(self.one, "Test identity one", self.rows[:1])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            self.freeze(self.one, "Test identity one", [self.rows[0], self.rows[0]])
        with self.assertRaisesRegex(ValueError, "decision field"):
            self.freeze(self.one, "Test identity one", [dict(self.rows[0], semantic_pass=""), self.rows[1]])
        self.assertFalse(self.one.exists())

    def test_rejects_unfinished_or_meta_enriched_packets(self):
        packet = json.loads(self.packet.read_bytes())
        packet[0]["trajectory"][0]["structured"]["action"] = "ask_question"
        self.packet.write_text(json.dumps(packet), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "Only completed"):
            self.freeze(self.one, "Test identity one")
        packet[0]["model"] = "synthetic-model"
        self.packet.write_text(json.dumps(packet), encoding="utf8")
        with self.assertRaisesRegex(ValueError, "Unexpected row"):
            self.freeze(self.one, "Test identity one")

    def test_requires_distinct_reviewers_of_the_same_packet(self):
        self.freeze(self.one, "Test identity one")
        self.freeze(self.two, "TEST IDENTITY ONE")
        with self.assertRaisesRegex(ValueError, "distinct"):
            self.execute("diff", self.review_args())
        self.packet.write_bytes(self.packet.read_bytes() + b"\n")
        with self.assertRaisesRegex(ValueError, "another packet"):
            self.execute("diff", self.review_args())
        self.assertFalse(self.lock.exists())

    def test_disagreement_needs_reason_and_attestation_before_lock(self):
        self.freeze(self.one, "Test identity one")
        self.freeze(self.two, "Test identity two", [dict(self.rows[0], semantic_pass="no"), self.rows[1]])
        differences = self.execute("diff", self.review_args())["disagreements"]
        self.assertEqual(len(differences), 1)
        self.assertEqual(differences[0]["trajectory_id"], "opaque-a")
        self.assertEqual(differences[0]["fields"], ["semantic_pass"])
        self.assertFalse(self.lock.exists())

        with self.assertRaisesRegex(ValueError, "reconciliation reason"):
            self.submit_lock(self.reconcile_sheet())
        sheet = self.reconcile_sheet("Synthetic reviewers reached agreement after checking the final conclusion.")
        with self.assertRaisesRegex(ValueError, "attest"):
            self.submit_lock(sheet, attest=False)
        result = self.submit_lock(sheet)
        self.assertEqual(result["reconciled_lock_sha256"], review.digest(self.lock.read_bytes()))
        original = self.lock.read_bytes()
        with self.assertRaises(FileExistsError):
            self.submit_lock(sheet)
        self.assertEqual(self.lock.read_bytes(), original)

    def test_reconciliation_cannot_alter_agreed_decisions(self):
        self.freeze(self.one, "Test identity one")
        self.freeze(self.two, "Test identity two")
        self.rows[0]["semantic_pass"] = "no"
        with self.assertRaisesRegex(ValueError, "agreed decision"):
            self.submit_lock(self.reconcile_sheet())
        self.assertFalse(self.lock.exists())


if __name__ == "__main__":
    unittest.main()
