import asyncio
import json
from pathlib import Path

import pytest

from llm_output_guard_lite import OutputGuardBlockedError, OutputGuardConfigurationError, create_output_guard

VECTORS = Path(__file__).resolve().parents[3] / "shared" / "test-vectors"


@pytest.mark.parametrize("vector", json.loads((VECTORS / "core.json").read_text()), ids=lambda m: m["name"])
def test_core_vector(vector):
    result = create_output_guard(vector.get("config")).check(vector["input"])
    assert result["decision"] == vector["decision"]
    assert result["allowed"] == (vector["decision"] != "BLOCK")
    assert result["sanitizedOutput"] == vector["output"]
    assert result.get("hypotheticalDecision") == vector.get("hypotheticalDecision")
    if "code" in vector:
        assert vector["code"] in [v["code"] for v in result["violations"]]


@pytest.mark.parametrize(("code", "sample"), [
    ("OPENAI_KEY", "sk-exampleOnlySynthetic0123456789"),
    ("GITHUB_TOKEN", "ghp_SyntheticFixture01234567890"),
    ("AWS_KEY", "AKIAEXAMPLE000000000"),
    ("SLACK_TOKEN", "xoxb-Example-Synthetic-0123456"),
    ("JWT", "eyJfixture.synthetic.signature"),
    ("BEARER", "Bearer sampleFixtureToken"),
    ("SENSITIVE_LITERAL", "confidential fixture"),
])
def test_credentials(code, sample):
    guard = create_output_guard({"sensitiveLiterals": ["confidential fixture"]})
    result = guard.check(sample)
    assert result["violations"][0]["code"] == code
    assert result["sanitizedOutput"] == "[REDACTED_SECRET]"


@pytest.mark.parametrize("config", [
    [], {"mode": "invalid"}, {"unknown": True}, {"maxBytes": True}, {"maxDepth": 33},
    {"phones": [""]}, {"rules": {"TEST": {}}}, {"rules": {"EMAIL": {"enabled": 1}}},
    {"rules": {"EMAIL": {"label": "invalid"}}}, {"url": {"hosts": ["https://domain.test"]}},
    {"url": {"entropyThreshold": float("inf")}}, {"url": {"subdomains": 1}},
    {"json": {"fences": 1}}, {"json": {"fields": {"a": {"allowed": [{}]}}}},
    {"audit": {"callback": False}}, {"audit": {"callback": print, "requestId": "bad id"}},
    {"audit": {"callback": print, "fingerprintSecret": ""}}, {"plugins": {"name": "mock"}},
    {"plugins": [{"name": "a", "validate": print}, {"name": "a", "validate": print}]},
    {"plugins": [{"name": "a", "validate": print, "timeoutMs": 0}]},
    {"streaming": "PASSTHROUGH_AUDIT"}, {"streaming": "INCREMENTAL", "mode": "BLOCK"},
    {"streaming": "INCREMENTAL", "keywords": ["a\nb"]},
])
def test_invalid_config(config):
    with pytest.raises(OutputGuardConfigurationError):
        create_output_guard(config)


def test_copy_policy_overlap_precedence_and_errors():
    cfg = {"rules": {"EMAIL": {"enabled": False}, "KEYWORD": {"label": "[FILTERED]"}},
           "keywords": ["abc", "cde"], "maxViolations": 1}
    guard = create_output_guard(cfg)
    cfg["rules"]["EMAIL"]["enabled"] = True
    assert guard.assert_safe("x@example.test abcde") == "x@example.test [FILTERED]"
    assert create_output_guard(cfg).check("x@example.test")["decision"] == "REDACT"
    strict = create_output_guard({"rules": {"EMAIL": {"action": "AUDIT", "severity": "LOW"},
                                            "SSN": {"action": "BLOCK"}}, "maxViolations": 1})
    assert strict.assert_safe("x@example.test") == "x@example.test"
    with pytest.raises(OutputGuardBlockedError) as err:
        strict.assert_safe("x@example.test 000-00-0000")
    assert err.value.result["violations"][0]["severity"] == "LOW"
    assert err.value.result["sanitizedOutput"] == ""
    assert guard.check(None)["violations"][0]["code"] == "INPUT_TYPE"
    with pytest.raises(TypeError):
        guard.repair_json(None)


def test_repairs_and_structural_values():
    p = {"fences": True, "prose": True, "trailingCommas": True, "unquotedKeys": True, "singleQuotes": True,
         "controlCharacters": True, "pythonLiterals": True, "autoClose": True, "undefinedAsNull": True}
    guard = create_output_guard({"json": p})
    repair = guard.repair_json("\x60\x60\x60json\n{a: 'line\nnext', b: True,}\n\x60\x60\x60")
    assert repair["operations"] == ["FENCE", "UNQUOTED_KEY", "SINGLE_QUOTES",
                                     "CONTROL_CHARACTER", "PYTHON_LITERAL", "TRAILING_COMMA"]
    assert repair["output"] == '{"a":"line\\nnext","b":true}'
    assert guard.assert_safe('text {"x": "user@example.test", "1": 1.0, "a": [0.000001, 1e-7, null]} end') == (
        '{"1":1,"x":"[REDACTED_EMAIL]","a":[0.000001,1e-7,null]}')
    lossy = guard.repair_json('{"x":undefined')
    assert lossy["output"] == '{"x":null}'
    assert lossy["truncated"] and lossy["lossy"] and lossy["valid"]
    assert guard.repair_json('{} []')["parsed"] is False

    schema = create_output_guard({"json": {"required": ["a", "y"], "fields": {
        "a": {"type": "number", "allowed": [1]}, "y": {"type": "array", "maxLength": 1},
    }}})
    assert schema.check('{"a":1.0,"y":[1]}')["allowed"]
    for bad in ('[]', '{"a":2,"y":[]}', '{"a":true,"y":[]}', '{"a":1,"y":[1,2]}'):
        assert schema.check(bad)["decision"] == "BLOCK"


@pytest.mark.parametrize("bad", ['{"x":undefined}', "[1e309]", "[1e-999]", "[01]", "[1,]",
                                 "[[[]]]", '{"a":1', '["unfinished', "[0] extra"])
def test_strict_json_and_depth(bad):
    guard = create_output_guard({"json": {}, "maxDepth": 2, "mode": "SHADOW_AUDIT"})
    assert guard.check(bad)["decision"] == "BLOCK"
    assert guard.repair_json(bad)["valid"] is False


def test_url_policies_and_limits():
    guard = create_output_guard({"url": {"hosts": ["example.test"], "subdomains": True,
                                          "protocolRelative": True, "entropyThreshold": 3}})
    assert guard.check("[read](//docs.example.test/a)")["decision"] == "ALLOW"
    assert guard.check("https://example.test/a?sig=ABCDEF0123456789abcdefghijklmnopqrstuvwxyz")["violations"][0]["code"] == "URL_ENTROPY"
    assert guard.check('<iframe src="https://example.test/a">')["decision"] == "BLOCK"
    assert guard.check('<img srcset="data:text/plain,source">')["decision"] == "BLOCK"
    assert guard.check("[read](data:text/plain,hi)")["decision"] == "REDACT"
    for bad in ("https://example.test:65536/a", "https://127.1", "[read](https://example.test/%q2)",
                "[read](https://example.test/?x=user%FF)"):
        assert guard.check(bad)["decision"] == ("ALLOW" if bad.endswith("%FF)") else "REDACT")
    for bad in ("![" + "a" * 3000, '<iframe src="' + "a" * 3000, "https://example.test/" + "a" * 3000):
        assert guard.check(bad)["decision"] == "BLOCK"
    assert guard.check("a" * 262145)["violations"][0]["code"] == "BYTE_LIMIT"
    assert guard.check("a" * 262143 + "@")["allowed"]
    assert guard.check("000-00-0000 " * 10000)["decision"] == "BLOCK"
    assert create_output_guard({"maxBytes": 5}).repair_json('{"x": 1}')["parsed"] is False
    assert create_output_guard({"maxBytes": 6, "keywords": ["abc"]}).check("abc")["decision"] == "BLOCK"


def test_audit_callback_privacy_and_isolation():
    events = []

    def callback(event):
        events.append(event)
        event["violations"][0]["severity"] = "LOW"
        raise RuntimeError("fixture callback exception")

    guard = create_output_guard({"mode": "BLOCK", "audit": {"callback": callback,
                                "requestId": "mock_1", "fingerprintSecret": "synthetic-key"}})
    result = guard.check("user@example.test")
    assert result["violations"][0]["severity"] == "HIGH"
    assert events[0]["auditId"] == result["auditId"]
    assert events[0]["requestId"] == "mock_1"
    assert len(events[0]["fingerprint"]) == 64
    assert "sanitizedOutput" not in events[0]
    assert "user@example.test" not in str(events[0])


def test_async_callback_limits_and_failures():
    async def run():
        gate = asyncio.Event()
        events = []

        async def callback(event):
            events.append(event)
            await gate.wait()
            raise RuntimeError("fixture audit exception")

        guard = create_output_guard({"audit": {"callback": callback}})
        await guard.check_async("a")
        await guard.check_async("b")
        await asyncio.sleep(0)
        assert len(events) == 1
        gate.set()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        await guard.check_async("c")
        await asyncio.sleep(0)
        assert len(events) == 2

    asyncio.run(run())


def test_structural_and_resource_caps():
    guard = create_output_guard({"json": {"autoClose": True, "singleQuotes": True}})
    assert guard.repair_json(r"""['it\'s', "\u0040"]""")["output"] == """["it's","@"]"""
    for text in ("{", "[", '{"a" 1}', "{bad-key: 1}", '["x' + "\\", '{"a":"bad\nstring"}',
                 "[" + "0," * 8192 + "0]", "[" * 9 + "0"):
        assert guard.repair_json(text)["valid"] is False
    assert create_output_guard({"json": {}}).check("[4111111111111111]")["decision"] == "BLOCK"
    assert create_output_guard({"json": {"fields": {"k": {"type": "string", "maxLength": 2}}}}).check(
        '{"k":"👋日","optional":true}')["allowed"]
    assert not create_output_guard({"json": {"fields": {"k": {"maxLength": 2}}}}).check('{"k":1}')["allowed"]
    assert create_output_guard({"keywords": ["a"]}).check("a" * 9000)["decision"] == "BLOCK"
    assert create_output_guard({"json": {"controlCharacters": True}, "maxBytes": 9}).repair_json('["\x00"]')["parsed"] is False


def test_url_supported_media_and_invalid_host_normalization():
    guard = create_output_guard({"url": {"mediaHosts": ["EXAMPLE.TEST."], "hosts": ["127.0.0.1"]}})
    assert guard.check('<img src="https://example.test/">')["allowed"]
    assert guard.check('<img alt="fixture">')["decision"] == "BLOCK"
    assert guard.check('<img src="https://example.test/?sample=value&amp;key=x">')["decision"] == "BLOCK"
    assert guard.check("https://127.0.0.1/path")["allowed"]
    assert guard.check("[label][reference]")["sanitizedOutput"] == "[BLOCKED_LINK]"
    assert create_output_guard({"rules": {"EMAIL": {"enabled": False}}}).check(
        "[Read](/search?e=user%40example.test)")["decision"] == "ALLOW"
    for host in ("👋.example", "xn--a.example", "xn--.example", "_" * 256):
        with pytest.raises(OutputGuardConfigurationError):
            create_output_guard({"url": {"hosts": [host]}})


def test_validation_failures_and_callback_without_event_loop(monkeypatch):
    from llm_output_guard_lite import _core

    def broken(*args):
        raise ValueError("private nested failure")

    monkeypatch.setattr(_core, "text_hits", broken)
    assert create_output_guard().check("fixture")["violations"][0]["code"] == "VALIDATOR_FAILURE"
    assert create_output_guard({"mode": "SHADOW_AUDIT"}).check("fixture")["decision"] == "BLOCK"

    async def callback(event):
        raise AssertionError("sync call has no loop")

    guard = create_output_guard({"failMode": "AUDIT", "audit": {"callback": callback}})
    assert guard.assert_safe("fixture") == "fixture"
