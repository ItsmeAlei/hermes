"""Where updates may come from: ``updates.source`` in config.yaml.

``fork`` (the default on this fork) keeps every update and refresh on this
checkout's own ``origin``:

* ``hermes update`` never adds, fetches or fast-forwards from an ``upstream``
  remote, and never pushes an upstream sync to the fork;
* release channels other than ``main`` and ``stable`` (which both resolve
  against ``origin``'s own repository) are refused, because their records are
  published on the official asset host;
* the plugin catalog is the in-tree ``plugins/catalog`` of this checkout, never
  the published ``plugin-catalog.json`` (so plugin pins and auto-updates only
  move when the fork does);
* the model catalog is the in-tree ``website/static/api/model-catalog.json``
  unless ``model_catalog.url`` names another source.

``official`` restores the upstream behaviour (sync with NousResearch, live
catalogs). Any other value reads as ``fork``: a typo must never reopen the
official feeds.
"""

from __future__ import annotations

import logging

logger = logging.getLogger(__name__)

SOURCE_FORK = "fork"
SOURCE_OFFICIAL = "official"
DEFAULT_SOURCE = SOURCE_FORK

PINNED_NOTICE = "Update source is pinned to your fork (updates.source: fork)"


def update_source(config: dict | None = None) -> str:
    """``fork`` or ``official``; ``fork`` when unset, malformed or unreadable."""
    if config is None:
        try:
            from hermes_cli.config import load_config

            config = load_config() or {}
        except Exception as exc:  # a broken config must not reopen the official feeds
            logger.debug("updates.source: config unreadable, staying on the fork: %s", exc)
            return DEFAULT_SOURCE
    section = config.get("updates") if isinstance(config, dict) else None
    value = section.get("source") if isinstance(section, dict) else None
    if value is None:  # a partial config (no updates.source) takes the shipped default
        value = _shipped_default()
    return SOURCE_OFFICIAL if str(value).strip().lower() == SOURCE_OFFICIAL else SOURCE_FORK


def _shipped_default() -> str:
    try:
        from hermes_cli.config_defaults import DEFAULT_CONFIG

        return str(DEFAULT_CONFIG["updates"]["source"])
    except Exception:
        return DEFAULT_SOURCE


def pinned_to_fork(config: dict | None = None) -> bool:
    """True when nothing may be pulled from NousResearch or its servers."""
    return update_source(config) == SOURCE_FORK


def pause_running_tasks(config: dict | None = None) -> bool:
    """``updates.pause_running_tasks``: pause live turns for an update and resume them afterwards
    (default on). A broken config keeps the default."""
    if config is None:
        try:
            from hermes_cli.config import load_config

            config = load_config() or {}
        except Exception as exc:
            logger.debug("updates.pause_running_tasks: config unreadable, using the default: %s", exc)
            config = {}
    section = config.get("updates") if isinstance(config, dict) else None
    value = section.get("pause_running_tasks") if isinstance(section, dict) else None
    if value is None:  # a partial config takes the shipped default
        try:
            from hermes_cli.config_defaults import DEFAULT_CONFIG

            value = DEFAULT_CONFIG["updates"].get("pause_running_tasks", True)
        except Exception:
            value = True
    from utils import is_truthy_value

    return is_truthy_value(value, default=True)
