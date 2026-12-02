from __future__ import annotations

import ipaddress
import math
import re
import unicodedata
from collections import Counter
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import unquote, urlsplit

LABELS = {
    "EMAIL": "[REDACTED_EMAIL]", "SSN": "[REDACTED_SSN]", "CARD": "[REDACTED_CARD]",
    "PHONE": "[REDACTED_PHONE]", "OPENAI_KEY": "[REDACTED_SECRET]",
    "GITHUB_TOKEN": "[REDACTED_SECRET]", "AWS_KEY": "[REDACTED_SECRET]",
    "SLACK_TOKEN": "[REDACTED_SECRET]", "JWT": "[REDACTED_SECRET]",
    "BEARER": "[REDACTED_SECRET]", "SENSITIVE_LITERAL": "[REDACTED_SECRET]",
    "KEYWORD": "[REDACTED_KEYWORD]", "EXTERNAL_MEDIA": "[BLOCKED_EXTERNAL_MEDIA]",
    "URL_POLICY": "[BLOCKED_LINK]", "URL_SENSITIVE": "[BLOCKED_LINK]", "URL_ENTROPY": "[BLOCKED_LINK]",
}
MEDIA_LIMIT = 2048


def utf16_length(text: str) -> int:
    return len(text) if text.isascii() else len(text.encode("utf-16-le", "surrogatepass")) // 2


def scalar_text(text: str) -> str:
    # Node encodes paired UTF-16 surrogates as a scalar and unpaired ones as U+FFFD.
    if _SURROGATE.search(text):
        return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")
    return text


_SURROGATE = re.compile(r"[\ud800-\udfff]")


def utf8(text: str) -> bytes:
    return scalar_text(text).encode("utf-8")


@dataclass
class Hit:
    code: str
    start: int
    end: int
    unsafe: bool = False


_PATTERNS = [
    ("SSN", re.compile(r"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)", re.ASCII)),
    ("CARD", re.compile(r"(?<!\d)\d(?:[ -]?\d){12,18}(?![ -]?\d)", re.ASCII)),
    ("OPENAI_KEY", re.compile(r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}", re.ASCII)),
    ("GITHUB_TOKEN", re.compile(r"\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}", re.ASCII)),
    ("AWS_KEY", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b", re.ASCII)),
    ("SLACK_TOKEN", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}", re.ASCII)),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+", re.ASCII)),
    ("BEARER", re.compile(r"\bBearer[ \t]+[A-Za-z0-9._~+/=-]{8,}", re.ASCII | re.I)),
]
_EMAIL_LOCAL = re.compile(r"[A-Z0-9.!#$%&'*+/=?^_`{|}~-]", re.ASCII | re.I)
_EMAIL_DOMAIN = re.compile(r"[A-Z0-9-]{1,63}(?:\.[A-Z0-9-]{1,63}){0,5}\.[A-Z]{2,63}\b", re.ASCII | re.I)


def _luhn(text: str) -> bool:
    digits = [int(c) for c in text if c.isascii() and c.isdigit()]
    if len(set(digits)) == 1:
        return False
    total = 0
    for i, digit in enumerate(reversed(digits)):
        value = digit * (2 if i % 2 else 1)
        total += value - 9 if value > 9 else value
    return total % 10 == 0


def text_hits(text: str, policy: Mapping[str, Any]) -> Iterator[Hit]:
    at = text.find("@")
    while at != -1:
        domain = _EMAIL_DOMAIN.match(text, at + 1)
        if domain:
            start = at
            while start > 0 and _EMAIL_LOCAL.fullmatch(text[start - 1]):
                start -= 1
            if start < at:
                yield Hit("EMAIL", start, domain.end())
        at = text.find("@", at + 1)
    for code, pattern in _PATTERNS:
        for match in pattern.finditer(text):
            if code != "CARD" or _luhn(match[0]):
                yield Hit(code, *match.span())
    for code, field in (("PHONE", "phones"), ("SENSITIVE_LITERAL", "sensitiveLiterals"), ("KEYWORD", "keywords")):
        for literal in policy.get(field, ()):
            start = text.find(literal)
            while start != -1:
                yield Hit(code, start, start + len(literal))
                start = text.find(literal, start + 1)


_ASCII_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
_DOTS = str.maketrans({"\u3002": ".", "\uff0e": ".", "\uff61": "."})


def hostname(raw: str) -> str:
    if re.search(r"[:/?#@%\\\s]", raw) or len(raw) > 1024:
        return ""
    domain = unicodedata.normalize("NFKC", raw.translate(_DOTS)).lower().removesuffix(".")
    labels = []
    for label in domain.split("."):
        if not label.isascii():
            # Use conservative Unicode labels. The stdlib IDNA 2003 codec maps ß to ss.
            if unicodedata.category(label[0])[0] == "M" or any(not (c == "-" or unicodedata.category(c)[0] in "LMN") for c in label):
                return ""
            label = "xn--" + label.encode("punycode").decode("ascii")
        elif label.startswith("xn--"):
            try:
                decoded = label[4:].encode("ascii").decode("punycode")
            except UnicodeError:
                return ""
            if decoded.isascii() or unicodedata.category(decoded[0])[0] == "M" or any(not (c == "-" or unicodedata.category(c)[0] in "LMN") for c in decoded):
                return ""
        if not _ASCII_LABEL.fullmatch(label):
            return ""
        labels.append(label)
    ascii_host = ".".join(labels)
    if len(ascii_host) > 253:
        return ""
    if re.fullmatch(r"[0-9]+|0x[0-9a-f]*", labels[-1]):
        # Reject noncanonical numeric hosts instead of applying browser IPv4 coercions.
        try:
            return str(ipaddress.IPv4Address(ascii_host))
        except ValueError:
            return ""
    return ascii_host


_START = re.compile(r"!?\[|<(?:img|iframe)\b|\bhttps?://", re.I | re.ASCII)
_CANDIDATE = re.compile(
    r"""(?:(\!?)\[[^\]\r\n]*\]\(([^\s()]+)(?:[ \t]+"[^"\r\n]*")?\)|(\!?)\[[^\]\r\n]*\]\[([^\]\r\n]*)\]|\[[^\]\r\n]+\]:[ \t]*([^\s]+)|<(img|iframe)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|(https?://[^\s<>"'\]\)]+))""",
    re.I,
)
_ATTRS = re.compile(r"""\s(src(?:set)?)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))""", re.I)
_UNSAFE_URL = re.compile(r"[\\\s\x00-\x1f\x7f]|%(?![0-9a-f]{2})", re.I)
_ENTROPY_SEGMENT = re.compile(r"[A-Za-z0-9_+=-]{24,}")


def _entropy(text: str) -> float:
    return -sum((n / len(text)) * math.log2(n / len(text)) for n in Counter(text).values())


def _url_findings(raw: str, media: bool, p: Mapping[str, Any], enabled: Callable[[str], bool]) -> Iterator[str]:
    rejected = "EXTERNAL_MEDIA" if media else "URL_POLICY"
    if _UNSAFE_URL.search(raw):
        yield rejected
        return
    url: Mapping[str, Any] = p.get("url", {})
    relative = raw.startswith("/") and not raw.startswith("//") and not media
    if relative:
        absolute = "https://relative.invalid" + raw
    elif raw.startswith("//") and url.get("protocolRelative"):
        absolute = "https:" + raw
    else:
        absolute = raw
    authority = re.match(r"https?://([^/?#]+)", absolute, re.I | re.ASCII)
    if not authority or any(c in authority[1] for c in "@%"):
        yield rejected
        return
    try:
        parsed = urlsplit(absolute)
        address = hostname(parsed.hostname or "")
        _ = parsed.port
    except ValueError:
        yield rejected
        return
    hosts = url.get("mediaHosts", []) if media else url.get("hosts")
    if not address or (not relative and hosts is not None and not any(
        address == host or (url.get("subdomains") and address.endswith("." + host)) for host in hosts
    )):
        yield rejected
    decoded = (parsed.path or "/") + ("?" + parsed.query if parsed.query else "") + ("#" + parsed.fragment if parsed.fragment else "")
    for attempt in range(3):
        if any(h.code != "KEYWORD" and enabled(h.code) for h in text_hits(decoded, p)):
            yield "URL_SENSITIVE"
            break
        if attempt == 2:
            break
        try:
            next_value = unquote(decoded.replace("+", " "), errors="strict")
        except UnicodeError:
            break
        if next_value == decoded:
            break
        decoded = next_value
    limit = url.get("entropyThreshold")
    if limit is not None and any(_entropy(m[0]) >= limit for m in _ENTROPY_SEGMENT.finditer(decoded)):
        yield "URL_ENTROPY"


def url_hits(text: str, p: Mapping[str, Any], enabled: Callable[[str], bool]) -> Iterator[Hit]:
    next_start = 0
    for start in _START.finditer(text):
        index = start.start()
        if index < next_start:
            continue
        prefix = start[0]
        segment = text[index:index + MEDIA_LIMIT + 1]
        candidate = _CANDIDATE.match(segment)
        image = prefix == "![" or prefix.startswith("<")
        if not candidate or utf16_length(candidate[0]) > MEDIA_LIMIT:
            if image or prefix.lower().startswith(("http:", "https:")) or re.match(r"\[[^\]\r\n]*\](?:\(|\[|:)", segment):
                yield Hit("EXTERNAL_MEDIA" if image else "URL_POLICY", index, index + len(segment), True)
            continue
        next_start = index + candidate.end()
        m = candidate.groups()
        media = bool(m[0] or m[2] or m[5])
        if m[3] is not None:
            yield Hit("EXTERNAL_MEDIA" if media else "URL_POLICY", index, next_start)
            continue
        urls = [u for u in (m[1], m[4], m[6]) if u is not None]
        if m[5]:
            for attr in _ATTRS.finditer(candidate[0]):
                value = next(v for v in attr.groups()[1:] if v is not None)
                if attr[1].lower() == "srcset" and not re.search(r"\bdata:", value, re.I):
                    urls.extend((entry.split() or [""])[0] for entry in value.split(","))
                else:
                    urls.append(value)
            if not urls or "&" in candidate[0]:
                yield Hit("EXTERNAL_MEDIA", index, next_start)
                continue
        for raw in urls:
            for code in _url_findings(raw, media, p, enabled):
                yield Hit(code, index, next_start)
