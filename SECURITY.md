# Security boundaries

Treat guard decisions as heuristic. Supported formats cover a limited subset of PII, credentials, Markdown and HTML, and false positives and misses are possible. Unicode content is preserved outside matched spans. Unicode email formats, confusable characters, renderer-specific Markdown, general HTML parsing, and obfuscated payloads are outside the detection guarantees.

This library is not a complete HTML sanitizer, Markdown renderer security layer, or XSS prevention library. Use renderer-level HTML restrictions, context-appropriate sanitization, and Content Security Policy. A URL allowlist does not establish destination trust or prevent redirects. The guard never fetches URLs.

Use the repository’s private vulnerability reporting form from the Security tab once the maintainer enables it. Before that channel is available, contact the maintainer privately through an established channel. Use synthetic examples and omit real credentials, PII, and private model outputs.
