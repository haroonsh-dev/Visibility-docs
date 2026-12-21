"""Quick connectivity verification script for the Google Ads API."""

from __future__ import annotations

import sys
from pathlib import Path

import yaml
from google.ads.googleads.client import GoogleAdsClient
from google.ads.googleads.errors import GoogleAdsException

SCRIPT_DIR = Path(__file__).resolve().parent
YAML_PATH = SCRIPT_DIR / "google-ads.yaml"


def _is_placeholder(value: object) -> bool:
    s = str(value or "").strip()
    return not s or s.startswith("<") or "paste-your-" in s.lower()


def main() -> int:
    if not YAML_PATH.exists():
        print(
            f"Config file not found: {YAML_PATH}\n"
            "Run get_refresh_token.py first to generate google-ads.yaml.",
            file=sys.stderr,
        )
        return 1

    raw = yaml.safe_load(YAML_PATH.read_text(encoding="utf-8")) or {}
    missing = [
        key
        for key in ("developer_token", "client_id", "client_secret", "refresh_token")
        if _is_placeholder(raw.get(key))
    ]
    if missing:
        print(
            f"Missing or placeholder value(s) in {YAML_PATH}: {', '.join(missing)}\n"
            "Fill them in (never commit this file), then re-run test_google_ads.py.",
            file=sys.stderr,
        )
        return 1

    client = GoogleAdsClient.load_from_storage(str(YAML_PATH))
    customer_service = client.get_service("CustomerService")

    try:
        response = customer_service.list_accessible_customers()
    except GoogleAdsException as exc:
        print(f"Google Ads API request failed (request_id={exc.request_id}):", file=sys.stderr)
        for err in exc.failure.errors:
            print(f"  - {err.message}", file=sys.stderr)
        return 1

    resource_names = list(response.resource_names)
    print(f"Connected! Accessible customers ({len(resource_names)}):")
    for name in resource_names:
        print(f"  - {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
