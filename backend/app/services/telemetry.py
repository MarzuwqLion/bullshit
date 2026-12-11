from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path

logger = logging.getLogger(__name__)


class NullTelemetrySink:
    """No-op telemetry sink when telemetry logging is disabled."""

    def record_claim_event(self, event: dict[str, object]) -> None:
        return None


class JsonlTelemetrySink:
    """Append-only JSONL telemetry sink for calibration & latency analysis.

    Only records structured scores, domains, latencies, and provenance metadata;
    never stores raw screenshot bytes or user credentials.
    """

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    def record_claim_event(self, event: dict[str, object]) -> None:
        payload = {
            "recorded_at": datetime.now(UTC).isoformat(),
            **event,
        }
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(payload, default=str) + "\n")
        except OSError as exc:
            logger.warning("Failed to write telemetry event to %s: %s", self.path, exc)
