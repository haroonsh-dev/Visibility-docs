"""Interactive OAuth 2.0 helper to generate a Google Ads API refresh token.

Reads credentials from environment variables or scripts/google-ads/.env (fallback: repo root .env),
opens the local browser OAuth flow for scope https://www.googleapis.com/auth/adwords,
prints the refresh token, and saves it to .env and google-ads.yaml (mode 0600).
"""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

import yaml
from dotenv import load_dotenv
from google_auth_oauthlib.flow import InstalledAppFlow

SCOPES = ["https://www.googleapis.com/auth/adwords"]
SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent.parent
LOCAL_ENV_PATH = SCRIPT_DIR / ".env"
ROOT_ENV_PATH = REPO_ROOT / ".env"
YAML_PATH = SCRIPT_DIR / "google-ads.yaml"


def _load_env() -> Path:
    if LOCAL_ENV_PATH.exists():
        load_dotenv(LOCAL_ENV_PATH, override=False)
        return LOCAL_ENV_PATH
    if ROOT_ENV_PATH.exists():
        load_dotenv(ROOT_ENV_PATH, override=False)
        return ROOT_ENV_PATH
    return LOCAL_ENV_PATH


def _clean_secret(value: str | None) -> str:
    raw = (value or "").strip()
    if not raw or raw.startswith("<") or "paste-your-" in raw.lower():
        return ""
    return raw


def _upsert_env_var(env_path: Path, key: str, value: str) -> None:
    line = f'{key}="{value}"'
    if env_path.exists():
        content = env_path.read_text(encoding="utf-8")
        pattern = re.compile(rf"^{re.escape(key)}=.*$", re.MULTILINE)
        if pattern.search(content):
            content = pattern.sub(line, content, count=1)
        else:
            sep = "" if (not content or content.endswith("\n")) else "\n"
            content = f"{content}{sep}{line}\n"
    else:
        content = f"{line}\n"
    env_path.write_text(content, encoding="utf-8")
    try:
        os.chmod(env_path, 0o600)
    except OSError:
        pass


def _write_google_ads_yaml(
    yaml_path: Path,
    *,
    developer_token: str,
    client_id: str,
    client_secret: str,
    refresh_token: str,
    login_customer_id: str,
) -> None:
    config: dict[str, object] = {
        "developer_token": developer_token or "<paste-your-developer-token-here>",
        "client_id": client_id,
        "client_secret": client_secret,
        "refresh_token": refresh_token,
        "use_proto_plus": True,
    }
    clean_cid = re.sub(r"[^0-9]", "", login_customer_id)
    if clean_cid:
        config["login_customer_id"] = clean_cid

    yaml_path.write_text(yaml.safe_dump(config, sort_keys=False), encoding="utf-8")
    try:
        os.chmod(yaml_path, 0o600)
    except OSError:
        pass


def main() -> int:
    env_path = _load_env()

    client_id = _clean_secret(os.getenv("GOOGLE_ADS_CLIENT_ID"))
    client_secret = _clean_secret(os.getenv("GOOGLE_ADS_CLIENT_SECRET"))
    login_customer_id = _clean_secret(os.getenv("GOOGLE_ADS_LOGIN_CUSTOMER_ID"))
    developer_token = _clean_secret(os.getenv("GOOGLE_ADS_DEVELOPER_TOKEN"))

    missing: list[str] = []
    if not client_id:
        missing.append("GOOGLE_ADS_CLIENT_ID")
    if not client_secret:
        missing.append("GOOGLE_ADS_CLIENT_SECRET")

    if missing:
        print(
            f"Missing required credential(s): {', '.join(missing)}\n"
            f"Set them in {env_path} or export them in your shell, then re-run this script.",
            file=sys.stderr,
        )
        return 1

    client_config = {
        "installed": {
            "client_id": client_id,
            "client_secret": client_secret,
            "auth_uri": "https://accounts.google.com/o/oauth2/auth",
            "token_uri": "https://oauth2.googleapis.com/token",
            "redirect_uris": ["http://localhost"],
        }
    }

    flow = InstalledAppFlow.from_client_config(client_config, scopes=SCOPES)
    credentials = flow.run_local_server(
        host="localhost",
        port=0,
        open_browser=True,
        access_type="offline",
        prompt="consent",
    )

    refresh_token = credentials.refresh_token
    if not refresh_token:
        print(
            "OAuth completed, but Google did not return a refresh_token. "
            "Revoke prior app access at https://myaccount.google.com/permissions and try again.",
            file=sys.stderr,
        )
        return 1

    print("\n=== Google Ads Refresh Token ===")
    print(refresh_token)
    print("================================\n")

    _upsert_env_var(env_path, "GOOGLE_ADS_REFRESH_TOKEN", refresh_token)
    _write_google_ads_yaml(
        YAML_PATH,
        developer_token=developer_token,
        client_id=client_id,
        client_secret=client_secret,
        refresh_token=refresh_token,
        login_customer_id=login_customer_id,
    )

    print(f"Saved GOOGLE_ADS_REFRESH_TOKEN to {env_path}")
    print(f"Saved Google Ads config to {YAML_PATH}")
    if not developer_token:
        print(
            "\nNote: GOOGLE_ADS_DEVELOPER_TOKEN is not set yet. "
            f"Add your Google Ads Developer Token to 'developer_token' in {YAML_PATH} "
            "(and GOOGLE_ADS_DEVELOPER_TOKEN in .env) before running test_google_ads.py."
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
