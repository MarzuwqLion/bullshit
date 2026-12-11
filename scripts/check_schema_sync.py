"""Verify schema parity between backend Pydantic models and frontend TypeScript types.

Run from repository root:
    python scripts/check_schema_sync.py
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = ROOT / "backend"
FRONTEND_TYPES = ROOT / "frontend" / "src" / "types.ts"

sys.path.insert(0, str(BACKEND_DIR))

from app.schemas import (  # noqa: E402
    CitedSource,
    ClaimVerdict,
    HealthResponse,
    PipelineMetadata,
    SourceStance,
    VerdictTier,
    VerificationReport,
)

INTERFACE_MODELS = {
    "CitedSource": CitedSource,
    "ClaimVerdict": ClaimVerdict,
    "PipelineMetadata": PipelineMetadata,
    "VerificationReport": VerificationReport,
    "HealthResponse": HealthResponse,
}

UNION_ENUMS = {
    "VerdictTier": VerdictTier,
    "SourceStance": SourceStance,
}


def parse_ts_interface_fields(source: str, name: str) -> set[str]:
    pattern = re.compile(rf"export\s+interface\s+{name}\s*\{{(.*?)\}}", re.DOTALL)
    match = pattern.search(source)
    if not match:
        raise ValueError(f"TypeScript interface '{name}' not found in {FRONTEND_TYPES}")
    body = match.group(1)
    fields: set[str] = set()
    for line in body.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("//"):
            continue
        field_match = re.match(r"([A-Za-z_][A-Za-z0-9_]*)\??\s*:", stripped)
        if field_match:
            fields.add(field_match.group(1))
    return fields


def parse_ts_string_union(source: str, name: str) -> set[str]:
    pattern = re.compile(rf"export\s+type\s+{name}\s*=(.*?);", re.DOTALL)
    match = pattern.search(source)
    if not match:
        raise ValueError(f"TypeScript union type '{name}' not found in {FRONTEND_TYPES}")
    return set(re.findall(r'"([^"]+)"', match.group(1)))


def main() -> int:
    ts_source = FRONTEND_TYPES.read_text(encoding="utf-8")
    errors: list[str] = []

    for name, model in INTERFACE_MODELS.items():
        py_fields = set(model.model_fields.keys())
        try:
            ts_fields = parse_ts_interface_fields(ts_source, name)
        except ValueError as exc:
            errors.append(str(exc))
            continue

        missing_in_ts = py_fields - ts_fields
        extra_in_ts = ts_fields - py_fields
        if missing_in_ts or extra_in_ts:
            errors.append(
                f"Interface drift on '{name}': "
                f"missing in TS={sorted(missing_in_ts)}, extra in TS={sorted(extra_in_ts)}"
            )

    for name, enum_cls in UNION_ENUMS.items():
        py_values = {member.value for member in enum_cls}
        try:
            ts_values = parse_ts_string_union(ts_source, name)
        except ValueError as exc:
            errors.append(str(exc))
            continue

        if py_values != ts_values:
            errors.append(
                f"Enum drift on '{name}': "
                f"missing in TS={sorted(py_values - ts_values)}, "
                f"extra in TS={sorted(ts_values - py_values)}"
            )

    if errors:
        print("Schema sync check FAILED:")
        for err in errors:
            print(f"  - {err}")
        return 1

    print("Schema sync check PASSED: backend Pydantic schemas and frontend TS types match.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
