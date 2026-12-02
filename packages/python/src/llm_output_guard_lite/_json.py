from __future__ import annotations

import json
import math
import re
from collections.abc import Mapping
from decimal import Decimal
from typing import Any, TypedDict

from ._inspect import utf8

MAX_DEPTH = 32
MAX_ITEMS = 8192
MAX_SAFE_INTEGER = 9007199254740991

_FLAGS = ("fences", "prose", "trailingCommas", "unquotedKeys", "singleQuotes",
          "controlCharacters", "pythonLiterals", "autoClose", "undefinedAsNull")
_FENCE = re.compile(r"^`{3}(?:json)?[ \t]*\r?\n([\s\S]*)\r?\n`{3}$", re.I)
_BRACKETS = re.compile(r"[\[\]{}]")
_WORD = re.compile(r"[a-zA-Z0-9_$+.-]+")
_KEY = re.compile(r"[a-zA-Z_$][a-zA-Z0-9_$]*")
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")
_NONZERO = re.compile(r"[1-9]")
_SURROGATE = re.compile(r"[\ud800-\udfff]")


class JsonRepair(TypedDict):
    output: str
    repaired: bool
    operations: list[str]
    lossy: bool
    truncated: bool
    parsed: bool
    valid: bool


def _type(value: object) -> str:
    return {str: "string", int: "number", float: "number", bool: "boolean",
            list: "array", dict: "object", type(None): "null"}.get(type(value), "")


def valid(value: object, policy: Mapping[str, Any]) -> bool:
    if isinstance(value, list):
        return not policy.get("required") and not policy.get("fields")
    if not isinstance(value, dict) or any(key not in value for key in policy.get("required", [])):
        return False
    for key, rule in policy.get("fields", {}).items():
        if key not in value:
            continue
        item = value[key]
        if "type" in rule and _type(item) != rule["type"]:
            return False
        if "allowed" in rule and not any(
            _type(option) == _type(item) and option == item for option in rule["allowed"]
        ):
            return False
        if "maxLength" in rule and (
            not isinstance(item, (str, list)) or len(item) > rule["maxLength"]
        ):
            return False
    return True


def _quote(value: str) -> str:
    return _SURROGATE.sub(lambda match: f"\\u{ord(match[0]):04x}", json.dumps(value, ensure_ascii=False))


def number_text(value: int | float) -> str:
    if value == 0:
        return "0"
    if isinstance(value, int):
        return str(value)
    text = repr(value)
    if "e" in text:
        mantissa, exponent = text.split("e")
        if -6 <= int(exponent) <= 20:
            return format(Decimal(text), "f").removesuffix(".0")
        return f"{mantissa}e{int(exponent):+d}"
    return text.removesuffix(".0")


def serialize(value: Any) -> str:
    if isinstance(value, str):
        return _quote(value)
    if type(value) in (int, float):
        return number_text(value)
    if isinstance(value, list):
        return "[" + ",".join(serialize(item) for item in value) + "]"
    if isinstance(value, dict):
        indices = sorted((k for k in value if re.fullmatch(r"0|[1-9][0-9]{0,9}", k) and int(k) < 4294967295), key=int)
        order = dict.fromkeys([*indices, *value])
        return "{" + ",".join(_quote(k) + ":" + serialize(value[k]) for k in order) + "}"
    return json.dumps(value, allow_nan=False)


class _Lexer:
    def __init__(self, source: str, policy: Mapping[str, Any], max_depth: int):
        self.source = source
        self.policy = policy
        self.max_depth = max_depth
        self.index = 0
        self.count = 0
        self.tokens: list[str] = []
        self.operations: dict[str, None] = {}
        self.truncated = False
        self.lossy = False

    def peek(self) -> str:
        return self.source[self.index:self.index + 1]

    def space(self) -> None:
        while self.peek() and self.peek() in " \t\r\n":
            self.index += 1

    def take(self) -> str:
        token = self.peek()
        self.index += 1
        return token

    def string(self) -> str:
        quote = self.take()
        if quote == "'":
            self.operations["SINGLE_QUOTES"] = None
        parts = ['"']
        while self.peek():
            c = self.take()
            if c == quote:
                parts.append('"')
                decoded: str = json.loads("".join(parts))
                return decoded
            if c == "\\":
                following = self.take()
                if not following:
                    break
                parts.append("'" if quote == "'" and following == "'" else "\\" + following)
            elif ord(c) < 32:
                if not self.policy.get("controlCharacters"):
                    raise ValueError
                self.operations["CONTROL_CHARACTER"] = None
                parts.append(_quote(c)[1:-1])
            else:
                parts.append('\\"' if c == '"' else c)
        self.truncated = True
        raise ValueError

    def word(self) -> str:
        match = _WORD.match(self.source, self.index)
        if match is None:
            raise ValueError
        self.index = match.end()
        return match[0]

    def quoted(self) -> bool:
        return self.peek() == '"' or (self.peek() == "'" and bool(self.policy.get("singleQuotes")))

    def container(self, opening: str, depth: int) -> None:
        if depth > self.max_depth:
            raise ValueError
        self.index += 1
        self.tokens.append(opening)
        is_object = opening == "{"
        close = "}" if is_object else "]"
        keys: set[str] = set()
        self.space()
        if self.peek() and self.peek() != close:
            while True:
                self.count += 1
                if self.count > MAX_ITEMS:
                    raise ValueError
                if is_object:
                    if self.quoted():
                        key = self.string()
                    elif self.policy.get("unquotedKeys"):
                        key = self.word()
                        if not _KEY.fullmatch(key):
                            raise ValueError
                        self.operations["UNQUOTED_KEY"] = None
                    else:
                        raise ValueError
                    if key in keys or key in ("__proto__", "constructor", "prototype"):
                        raise ValueError
                    keys.add(key)
                    self.tokens.extend((_quote(key), ":"))
                    self.space()
                    if self.take() != ":":
                        raise ValueError
                self.value(depth + 1)
                self.space()
                if self.peek() != ",":
                    break
                self.index += 1
                self.space()
                if self.peek() == close:
                    if not self.policy.get("trailingCommas"):
                        raise ValueError
                    self.operations["TRAILING_COMMA"] = None
                    break
                self.tokens.append(",")
        if self.peek() == close:
            self.index += 1
        elif not self.peek():
            self.truncated = True
            if not self.policy.get("autoClose") or depth > 8 or self.tokens[-1] == opening:
                raise ValueError
            self.lossy = True
            self.operations["AUTO_CLOSE"] = None
        else:
            raise ValueError
        self.tokens.append(close)

    def value(self, depth: int) -> None:
        self.space()
        c = self.peek()
        if c in ("{", "["):
            self.container(c, depth)
            return
        if self.quoted():
            self.tokens.append(_quote(self.string()))
            return
        if not c:
            self.truncated = True
        literal = self.word()
        replacements = {"True": "true", "False": "false", "None": "null"}
        if self.policy.get("pythonLiterals") and literal in replacements:
            self.operations["PYTHON_LITERAL"] = None
            literal = replacements[literal]
        elif self.policy.get("undefinedAsNull") and literal == "undefined":
            self.lossy = True
            self.operations["UNDEFINED_AS_NULL"] = None
            literal = "null"
        elif literal not in ("true", "false", "null"):
            if not _NUMBER.fullmatch(literal):
                raise ValueError
            n = float(literal)
            if not math.isfinite(n) or (n.is_integer() and abs(n) > MAX_SAFE_INTEGER):
                raise ValueError
            if n == 0 and _NONZERO.search(re.split("[eE]", literal, maxsplit=1)[0]):
                raise ValueError
        self.tokens.append(literal)

    def document(self) -> str:
        fence = _FENCE.fullmatch(self.source)
        if fence and self.policy.get("fences"):
            self.source = fence[1].strip()
            self.operations["FENCE"] = None
        if self.policy.get("prose"):
            first = _BRACKETS.search(self.source)
            if first is None:
                raise ValueError
            self.index = first.start()
            if self.index:
                self.operations["PROSE"] = None
        if self.peek() not in ("{", "["):
            raise ValueError
        self.value(1)
        self.space()
        if self.index < len(self.source):
            if not self.policy.get("prose") or _BRACKETS.search(self.source, self.index):
                raise ValueError
            self.operations["PROSE"] = None
        return "".join(self.tokens)


def parse_json(text: str, policy: Mapping[str, Any], max_bytes: int, max_depth: int) -> JsonRepair:
    if len(text) > max_bytes or len(utf8(text)) > max_bytes:
        return {"output": "", "repaired": False, "operations": [], "lossy": False,
                "truncated": False, "parsed": False, "valid": False}
    lexer = _Lexer(text.strip(" \t\r\n"), policy, max_depth)
    output = ""
    parsed = structural = False
    try:
        output = lexer.document()
        if len(utf8(output)) > max_bytes:
            raise ValueError
        value = json.loads(output)
        parsed = True
        structural = valid(value, policy)
    except ValueError:
        output = ""
    return {"output": output, "repaired": bool(lexer.operations), "operations": list(lexer.operations),
            "lossy": lexer.lossy, "truncated": lexer.truncated, "parsed": parsed, "valid": structural}
