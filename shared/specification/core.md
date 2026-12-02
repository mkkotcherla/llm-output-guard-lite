# OG-01A core contract

## API and decisions

`createOutputGuard(config?)` returns synchronous `check(output)`, `assertSafe(output)`, and `repairJson(output)` methods. Invalid configuration raises `OutputGuardConfigurationError`. `check` returns a block for non-string input. `assertSafe` returns the permitted string or throws `OutputGuardBlockedError` with the policy result. A non-string argument to `repairJson` raises `TypeError`.

Every result has `allowed`, `sanitizedOutput`, `decision`, `violations`, `auditId` and `latencyMs`. Blocks return an empty string. Shadow mode adds `hypotheticalDecision` and ordinarily returns the input unchanged. Resource limits and JSON parse failures are enforced in shadow mode.

Default mode is `REDACT`. In `BLOCK`, unspecified non-audit rules block. Explicit per-rule actions take precedence over mode defaults. Across findings, BLOCK takes precedence over REDACT, which takes precedence over AUDIT. Ambiguous spans requiring enforcement block. Overlapping redaction spans merge into their union, with the earliest start and then longest span determining the label. Ties follow detection order. Audits report the first occurrence of each code, without matched strings or offsets. The reporting cap does not suppress decisions.

## Configuration

| Field | Contract |
| --- | --- |
| `mode` | REDACT, BLOCK or SHADOW_AUDIT |
| `maxBytes` | Input and sanitized text UTF-8 bytes, at most 262144 |
| `maxDepth` | JSON container depth, at most 32 |
| `maxViolations` | Maximum distinct codes reported, at most 100 |
| `rules` | Code to enabled, action, severity or label overrides. Custom labels are bracket-wrapped ASCII letters, digits, spaces, underscores or hyphens |
| `phones`, `sensitiveLiterals`, `keywords` | Case-sensitive literal matches, up to 32 entries each and 256 UTF-16 code units per entry. List explicit phone variants as needed |
| `url` | hosts, mediaHosts, subdomains, protocolRelative, entropyThreshold |
| `json` | Enables JSON mode. Repair flags and root-object field checks are described below |
| `failMode` | BLOCK by default. AUDIT can return the original output on validator failures subject to known blocks and hard limits |
| `audit` | callback, optional requestId, optional fingerprintSecret |

Config objects are defensively copied. Severity levels are LOW, MEDIUM and HIGH. The default is HIGH, except URL_ENTROPY is LOW. Custom callbacks and configuration are trusted application input.

## Identifiers and defaults

| Validator | Codes and labels |
| --- | --- |
| text | EMAIL → [REDACTED_EMAIL], SSN → [REDACTED_SSN], CARD → [REDACTED_CARD], PHONE → [REDACTED_PHONE], KEYWORD → [REDACTED_KEYWORD] |
| text | OPENAI_KEY, GITHUB_TOKEN, AWS_KEY, SLACK_TOKEN, JWT, BEARER, SENSITIVE_LITERAL → [REDACTED_SECRET] |
| url | EXTERNAL_MEDIA → [BLOCKED_EXTERNAL_MEDIA], URL_POLICY and URL_SENSITIVE → [BLOCKED_LINK], URL_ENTROPY → audit by default when enabled by a threshold |
| resource | INPUT_TYPE, BYTE_LIMIT |
| json | JSON_INVALID |
| engine | VALIDATOR_FAILURE |

EXTERNAL_MEDIA blocks by default. A detected prohibited URL or encoded sensitive value replaces its recognized enclosing construct when safe under the policy. Candidates are bounded at 2048 UTF-16 code units. The supported Markdown subset includes simple inline links and images and reference definitions. Recognized reference-use forms are conservatively flagged without resolving their destination. Recognized HTML wrappers include img and iframe opening tags with src and srcset. An opening tag that cannot be safely delimited blocks under an enforcing policy. Use the renderer's own restrictions for other constructs.

Absolute URLs require HTTP(S). Root-relative links are accepted and inspected. Credentials and percent-encoded authority syntax are rejected. Protocol-relative URLs require opt-in. Host comparison uses IDNA ASCII conversion, lowercase, single trailing-dot removal, and exact matching with optional dot-delimited subdomains. The normal link allowlist defaults to unrestricted hosts. The external media allowlist defaults to empty. URL path, query and fragment inspection uses at most two percent-decoding passes within a bounded candidate. The entropy rule measures long ASCII token-like segments and defaults to AUDIT when a threshold is configured.

## JSON mode

The lexer accepts exactly one object or array, at most 8192 total properties and array elements, and preserves duplicate-key information long enough to reject duplicates. It rejects prototype-sensitive keys and non-finite, underflowed or unsafe integral IEEE 754 values. Other decimals use native binary64 rounding. Key or numeric findings that require redaction cause a block. The guard inspects decoded string values, validates the configured field checks again after redaction, and rechecks the serialized output.

The optional `required` list identifies root-object fields. Each `fields` entry can constrain `type`, scalar `allowed` values and `maxLength` for strings (Unicode code points) or arrays. Field constraints apply to root object properties.

Repair switches default to off. Available switches and operation identifiers are fences (FENCE), prose (PROSE), trailingCommas (TRAILING_COMMA), unquotedKeys (UNQUOTED_KEY), singleQuotes (SINGLE_QUOTES), controlCharacters (CONTROL_CHARACTER), pythonLiterals (PYTHON_LITERAL), autoClose (AUTO_CLOSE), and undefinedAsNull (UNDEFINED_AS_NULL). Prose extraction rejects additional bracketed documents. The last two switches are lossy. Auto-close only closes containers at supported depths of up to eight after a complete value.

`repairJson` returns `output`, `repaired`, `operations`, `lossy`, `truncated`, `parsed`, and `valid`. Its output can contain sensitive data. Use `check` with JSON mode for security inspection.

## Audit

The callback receives the decision and privacy-safe metadata without `sanitizedOutput`, along with mode, timestamp, optional caller-supplied requestId, and optional HMAC-SHA-256 fingerprint of size-bounded input. Use an opaque request ID. Auditing is best effort. One callback can be in flight per guard, and later events are dropped while it stays pending. Rejections do not affect decisions. Synchronous callbacks execute on the caller's thread.

The [canonical fixtures](../test-vectors/core.json) establish the initial behavior baseline. Audit IDs and latency are intentionally excluded from expected values.
