from __future__ import annotations

import math
import re
from collections.abc import Mapping
from copy import deepcopy
from typing import Any, NoReturn

from ._inspect import LABELS, hostname, utf16_length
from ._json import MAX_DEPTH, MAX_SAFE_INTEGER, _FLAGS
from ._types import OutputGuardConfigurationError

MAX_BYTES = 256 * 1024
MAX_VIOLATIONS = 100


def invalid() -> NoReturn:
    raise OutputGuardConfigurationError("Invalid output guard configuration")


def _object(value: object, keys: tuple[str, ...] | None = None) -> dict[str, Any]:
    if not isinstance(value, Mapping) or any(not isinstance(k, str) or (keys is not None and k not in keys) for k in value):
        invalid()
    return dict(value)


def _option(mapping: Mapping[str, Any], key: str, choices: tuple[Any, ...]) -> None:
    if key in mapping and not any(type(mapping[key]) is type(choice) and mapping[key] == choice for choice in choices):
        invalid()


def _integer(mapping: Mapping[str, Any], key: str, lo: int, hi: int) -> None:
    if key in mapping:
        n = mapping[key]
        if type(n) is not int or not lo <= n <= hi:
            invalid()


def _strings(value: Any, max_entries: int = 32) -> None:
    if not isinstance(value, list) or len(value) > max_entries or any(
        not isinstance(v, str) or not v or utf16_length(v) > 256 for v in value
    ):
        invalid()


def _literal(value: object) -> bool:
    if value is None or type(value) is bool:
        return True
    if isinstance(value, str):
        return utf16_length(value) <= 1024
    if isinstance(value, int):
        return abs(value) <= MAX_SAFE_INTEGER
    return isinstance(value, float) and math.isfinite(value) and (not value.is_integer() or abs(value) <= MAX_SAFE_INTEGER)


def configure(config: Mapping[str, Any] | None) -> dict[str, Any]:
    fields = ("mode", "maxBytes", "maxDepth", "maxViolations", "rules", "phones", "sensitiveLiterals",
              "keywords", "url", "json", "failMode", "audit", "streaming", "plugins")
    p = _object(config if config is not None else {}, fields)
    _option(p, "mode", ("REDACT", "BLOCK", "SHADOW_AUDIT"))
    _option(p, "streaming", ("BUFFERED", "INCREMENTAL", "PASSTHROUGH_AUDIT"))
    _option(p, "failMode", ("BLOCK", "AUDIT"))
    for key, upper in (("maxBytes", MAX_BYTES), ("maxDepth", MAX_DEPTH), ("maxViolations", MAX_VIOLATIONS)):
        _integer(p, key, 1, upper)
    for key in ("phones", "sensitiveLiterals", "keywords"):
        if key in p:
            _strings(p[key])
    if "rules" in p:
        rules = _object(p["rules"], tuple(LABELS))
        for code, value in rules.items():
            rule = rules[code] = _object(value, ("enabled", "action", "severity", "label"))
            _option(rule, "enabled", (True, False))
            _option(rule, "action", ("BLOCK", "REDACT", "AUDIT"))
            _option(rule, "severity", ("LOW", "MEDIUM", "HIGH"))
            if "label" in rule and (not isinstance(rule["label"], str) or not re.fullmatch(r"\[[A-Za-z0-9_ -]{1,64}\]", rule["label"])):
                invalid()
        p["rules"] = rules
    if "url" in p:
        url = _object(p["url"], ("hosts", "mediaHosts", "subdomains", "protocolRelative", "entropyThreshold"))
        for key in ("hosts", "mediaHosts"):
            if key in url:
                _strings(url[key])
                url[key] = [hostname(x) for x in url[key]]
                if "" in url[key]:
                    invalid()
        for key in ("subdomains", "protocolRelative"):
            _option(url, key, (True, False))
        if "entropyThreshold" in url:
            threshold = url["entropyThreshold"]
            if type(threshold) not in (int, float) or not 0 < threshold <= 6:
                invalid()
        p["url"] = url
    if "json" in p:
        policy = _object(p["json"], (*_FLAGS, "required", "fields"))
        for flag in _FLAGS:
            _option(policy, flag, (True, False))
        if "required" in policy:
            _strings(policy["required"], 128)
        if "fields" in policy:
            rules = _object(policy["fields"])
            _strings(list(rules), 128)
            for key, value in rules.items():
                rule = rules[key] = _object(value, ("type", "allowed", "maxLength"))
                _option(rule, "type", ("string", "number", "boolean", "object", "array", "null"))
                _integer(rule, "maxLength", 0, MAX_BYTES)
                if "allowed" in rule and (not isinstance(rule["allowed"], list) or len(rule["allowed"]) > 128
                                          or not all(map(_literal, rule["allowed"]))):
                    invalid()
            policy["fields"] = rules
        p["json"] = policy

    audit = None
    if "audit" in p:
        audit = _object(p.pop("audit"), ("callback", "requestId", "fingerprintSecret"))
        if not callable(audit.get("callback")):
            invalid()
        if "requestId" in audit and (not isinstance(audit["requestId"], str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", audit["requestId"])):
            invalid()
        if "fingerprintSecret" in audit and (not isinstance(audit["fingerprintSecret"], str)
                                            or not 1 <= utf16_length(audit["fingerprintSecret"]) <= 4096):
            invalid()
    raw_plugins = p.pop("plugins", [])
    plugins = []
    names: set[str] = set()
    if not isinstance(raw_plugins, list) or len(raw_plugins) > 16:
        invalid()
    for raw in raw_plugins:
        plugin = _object(raw, ("name", "priority", "timeoutMs", "failMode", "validate"))
        name = plugin.get("name")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", name) or name in names or not callable(plugin.get("validate")):
            invalid()
        names.add(name)
        _integer(plugin, "priority", -1000, 1000)
        _integer(plugin, "timeoutMs", 1, 5000)
        _option(plugin, "failMode", ("BLOCK", "AUDIT"))
        plugins.append(plugin)
    streaming = p.get("streaming", "BUFFERED")
    if streaming == "INCREMENTAL" and (p.get("mode") in ("BLOCK", "SHADOW_AUDIT") or "json" in p or plugins or
                                       any("\n" in v for key in ("phones", "keywords", "sensitiveLiterals") for v in p.get(key, []))):
        invalid()
    if streaming == "PASSTHROUGH_AUDIT" and (p.get("mode") != "SHADOW_AUDIT" or "json" in p or plugins):
        invalid()
    result = deepcopy(p)
    result["audit"] = audit
    result["plugins"] = sorted(plugins, key=lambda plugin: plugin.get("priority", 0))
    return result
