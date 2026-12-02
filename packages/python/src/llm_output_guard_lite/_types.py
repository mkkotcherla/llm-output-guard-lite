from __future__ import annotations

from typing import Literal, TypedDict

Decision = Literal["ALLOW", "REDACT", "BLOCK"]
Mode = Literal["REDACT", "BLOCK", "SHADOW_AUDIT"]
StreamStatus = Literal["COMPLETED", "BLOCKED", "ABORTED"]


class Violation(TypedDict):
    code: str
    severity: str
    validator: str


class _Metadata(TypedDict):
    allowed: bool
    decision: Decision
    violations: list[Violation]
    auditId: str
    latencyMs: float


class ResultMetadata(_Metadata, total=False):
    hypotheticalDecision: Decision


class OutputGuardResult(ResultMetadata):
    sanitizedOutput: str


class StreamInfo(TypedDict):
    status: StreamStatus
    inputBytes: int
    emittedBytes: int
    partialEmission: bool


class StreamSummary(ResultMetadata):
    stream: StreamInfo


class AuditEvent(ResultMetadata):
    timestamp: str
    mode: Mode


class AuditMetadata(AuditEvent, total=False):
    requestId: str
    fingerprint: str
    stream: StreamInfo


class _StreamUpdate(TypedDict):
    output: str


class StreamUpdate(_StreamUpdate, total=False):
    summary: StreamSummary


class OutputGuardConfigurationError(ValueError):
    pass


class OutputGuardBlockedError(Exception):
    def __init__(self, result: OutputGuardResult):
        super().__init__("Output rejected by policy")
        self.result = result


class OutputGuardUnsupportedResponseError(ValueError):
    def __init__(self) -> None:
        super().__init__("Provider request or response is outside the supported text contract")
