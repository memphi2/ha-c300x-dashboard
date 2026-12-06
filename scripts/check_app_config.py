#!/usr/bin/env python3
"""Validate the app files with the Supervisor's own schemas.

Needs a Supervisor source checkout and its requirements:

    PYTHONPATH=/path/to/supervisor python scripts/check_app_config.py
"""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import MagicMock

import yaml
from supervisor.apps.options import AppOptions
from supervisor.apps.validate import SCHEMA_APP_CONFIG, SCHEMA_APP_TRANSLATIONS
from supervisor.store.validate import SCHEMA_REPOSITORY_CONFIG

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT
TOKEN = "t" * 40


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def main() -> int:
    config = SCHEMA_APP_CONFIG(load(APP / "config.yaml"))
    for translation in sorted((APP / "translations").glob("*.yaml")):
        SCHEMA_APP_TRANSLATIONS(load(translation))
    SCHEMA_REPOSITORY_CONFIG(load(ROOT / "repository.yaml"))

    options = AppOptions(MagicMock(), config["schema"], config["name"], config["slug"])
    defaults = dict(config["options"])
    if options(defaults) != defaults:
        print("the default options change when the Supervisor reads them")
        return 1
    options({**defaults, "access_token": TOKEN, "ha_url": "https://homeassistant:8123", "url_query": "kiosk"})
    failures = []
    for wrong in ({"dashboards": ["lovelace"]}, {"fps": 31}, {"rtsp_path": "a b"}, {"ha_url": "http://ha:8123/path"}, {"theme": "blue"}):
        try:
            options({**defaults, **wrong})
        except Exception:  # noqa: BLE001 - any refusal is the expected outcome
            continue
        failures.append(wrong)
    if failures:
        print(f"accepted wrong options: {failures}")
        return 1
    print(f"{config['slug']} {config['version']}: config, translations, repository and options valid")
    return 0


if __name__ == "__main__":
    sys.exit(main())
