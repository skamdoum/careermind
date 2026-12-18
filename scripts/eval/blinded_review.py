"""Validate and lock two independent human reviews without reading attribution."""

import argparse
import csv
import hashlib
import io
import json
import os
from pathlib import Path


DECISIONS = {
    "semantic_pass": {"yes", "no"},
    "material_unsupported_claim": {"yes", "no"},
    "material_regression": {"yes", "no"},
    "literal_only_issue": {"yes", "no"},
    "case_specific_result": {"pass", "fail"},
}
LABEL_FIELDS = (
    "trajectory_id", "scenario", *DECISIONS, "turn_or_field", "source_and_principal_reason",
)
RECONCILED_FIELDS = (*LABEL_FIELDS, "reconciliation_reason")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_packet(path):
    data = path.read_bytes()
    rows = json.loads(data)
    if not isinstance(rows, list) or not rows:
        raise ValueError("Expected a nonempty blinded trajectory packet")
    cases = {}
    for row in rows:
        if not isinstance(row, dict) or set(row) != {"id", "scenario", "trajectory"}:
            raise ValueError("Unexpected row fields in blinded trajectory packet")
        key, case, turns = row["id"], row["scenario"], row["trajectory"]
        if not isinstance(key, str) or not key.strip() or key in cases:
            raise ValueError("Blinded trajectory IDs must be nonempty and unique")
        if not isinstance(case, str) or not case.strip() or not isinstance(turns, list) or not turns:
            raise ValueError("Each blinded row needs a scenario and a trajectory")
        for index, turn in enumerate(turns):
            if (
                not isinstance(turn, dict)
                or set(turn) - {"index", "role", "content", "structured"}
                or turn.get("index") != index
                or turn.get("role") not in {"assistant", "user"}
                or not isinstance(turn.get("content"), str)
            ):
                raise ValueError(f"Unexpected turn in blinded trajectory {key}")
        last = turns[-1].get("structured")
        if turns[-1]["role"] != "assistant" or not isinstance(last, dict) or last.get("action") != "stop_and_conclude":
            raise ValueError(f"Only completed trajectories are eligible for review: {key}")
        cases[key] = case
    return digest(data), cases


def validate_labels(rows, cases, reconciled=False):
    expected_fields = RECONCILED_FIELDS if reconciled else LABEL_FIELDS
    labels = {}
    for row in rows:
        if not isinstance(row, dict) or set(row) != set(expected_fields) or any(
            not isinstance(value, str) for value in row.values()
        ):
            raise ValueError("Unexpected or missing label fields")
        key = row["trajectory_id"]
        if key not in cases or key in labels or row["scenario"] != cases[key]:
            raise ValueError(f"Unknown or duplicate ID or mismatched scenario: {key}")
        if any(row[field] not in values for field, values in DECISIONS.items()):
            raise ValueError(f"Complete every decision field for {key}")
        if not row["turn_or_field"].strip() or not row["source_and_principal_reason"].strip():
            raise ValueError(f"Provide the turn or field and the source-based reason for {key}")
        labels[key] = row
    if set(labels) != set(cases):
        raise ValueError("Provide exactly one label for every blinded trajectory")
    return labels


def read_labels(path, cases, reconciled=False):
    data = path.read_bytes()
    reader = csv.DictReader(io.StringIO(data.decode("utf-8-sig"), newline=""))
    expected = RECONCILED_FIELDS if reconciled else LABEL_FIELDS
    if tuple(reader.fieldnames or ()) != expected:
        raise ValueError("The label sheet header does not match the review template")
    return digest(data), validate_labels(reader, cases, reconciled)


def write_once(path, document):
    encoded = json.dumps(document, indent=2, ensure_ascii=False).encode("utf-8") + b"\n"
    # An existing lock is never replaced. A partial write is invalid JSON and fails closed.
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as file:
        file.write(encoded)
        file.flush()
        os.fsync(file.fileno())
    return digest(encoded)


def validate_review(record, packet_hash, cases):
    if (
        not isinstance(record, dict)
        or set(record) != {"packet_sha256", "reviewer", "attestation", "labels_sha256", "labels"}
        or record["packet_sha256"] != packet_hash
        or not isinstance(record["reviewer"], str)
        or not record["reviewer"].strip()
        or record["attestation"] != "human, independent, blinded"
        or not isinstance(record["labels"], list)
    ):
        raise ValueError("Invalid attestation or review from another packet")
    return validate_labels(record["labels"], cases)


def collect_reviews(args, packet_hash, cases):
    documents = [args.review_one.read_bytes(), args.review_two.read_bytes()]
    reviews = [json.loads(data) for data in documents]
    labels = [validate_review(review, packet_hash, cases) for review in reviews]
    names = [review["reviewer"] for review in reviews]
    if names[0].strip().casefold() == names[1].strip().casefold():
        raise ValueError("Two distinct human reviewers are required")
    differences = {
        key: [field for field in DECISIONS if labels[0][key][field] != labels[1][key][field]]
        for key in cases
    }
    return names, labels, [digest(data) for data in documents], differences


def execute(args):
    packet_hash, cases = read_packet(args.packet)
    if args.command == "freeze":
        if not args.reviewer.strip() or not args.attest_human_independent_blinded:
            raise ValueError("A human reviewer must attest to independent blinded review")
        sheet_hash, labels = read_labels(args.labels, cases)
        document = {
            "packet_sha256": packet_hash, "reviewer": args.reviewer.strip(),
            "attestation": "human, independent, blinded", "labels_sha256": sheet_hash,
            "labels": list(labels.values()),
        }
        return {"review_sha256": write_once(args.out, document)}

    names, labels, review_hashes, differences = collect_reviews(args, packet_hash, cases)
    if args.command == "diff":
        return {
            "packet_sha256": packet_hash,
            "review_sha256": review_hashes,
            "disagreements": [
                {"trajectory_id": key, "scenario": cases[key], "fields": differences[key],
                 "review_one": labels[0][key], "review_two": labels[1][key]}
                for key in cases if differences[key]
            ],
        }

    sheet_hash, final = read_labels(args.labels, cases, reconciled=True)
    attestations = json.loads(args.attestations.read_bytes())
    expected = {
        "packet_sha256": packet_hash, "review_sha256": review_hashes, "reviewers": names,
        "reconciled_labels_sha256": sheet_hash,
        "both_reviewers_attest_reconciled_while_blinded": True,
    }
    if not isinstance(attestations, dict) or attestations != expected or attestations.get(
        "both_reviewers_attest_reconciled_while_blinded"
    ) is not True:
        raise ValueError("Both blinded humans must attest to reconciliation for these frozen inputs")
    for key, row in final.items():
        for field in DECISIONS:
            if field not in differences[key] and row[field] != labels[0][key][field]:
                raise ValueError(f"The reconciled sheet changes an agreed decision: {key}, {field}")
        if differences[key] and not row["reconciliation_reason"].strip():
            raise ValueError(f"Provide a reconciliation reason for {key}")
    document = {**expected, "labels": list(final.values())}
    return {"reconciled_lock_sha256": write_once(args.out, document)}


def parser():
    result = argparse.ArgumentParser(description=__doc__)
    commands = result.add_subparsers(dest="command", required=True)
    freeze = commands.add_parser("freeze")
    diff = commands.add_parser("diff")
    lock = commands.add_parser("lock")
    for command in (freeze, diff, lock):
        command.add_argument("--packet", required=True, type=Path)
    freeze.add_argument("--reviewer", required=True)
    freeze.add_argument("--attest-human-independent-blinded", action="store_true")
    for command in (diff, lock):
        command.add_argument("--review-one", required=True, type=Path)
        command.add_argument("--review-two", required=True, type=Path)
    for command in (freeze, lock):
        command.add_argument("--labels", required=True, type=Path)
        command.add_argument("--out", required=True, type=Path)
    lock.add_argument("--attestations", required=True, type=Path)
    return result


def main():
    cli = parser()
    try:
        print(json.dumps(execute(cli.parse_args()), indent=2))
    except (OSError, ValueError, csv.Error) as error:
        cli.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
