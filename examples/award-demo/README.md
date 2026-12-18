# Customer support demo

Run a mock support workflow through the published npm package. The demo shows the decisions and exactly what reaches the customer or support queue.

[**Customer support demo** (MP4, 1 min 35 sec)](https://raw.githubusercontent.com/mkkotcherla/llm-output-guard-lite/main/examples/award-demo/customer-support-demo.mp4) · [Download captions](https://raw.githubusercontent.com/mkkotcherla/llm-output-guard-lite/main/examples/award-demo/customer-support-demo.srt)

The video pairs recorded terminal output from version 0.1.2 with code excerpts, synthetic narration, and on-screen captions. If your browser downloads the MP4, open it in a video player.

## Run

From this directory, use Node.js 18 or later.

```sh
npm ci --ignore-scripts
npm run demo
```

Dependency installation uses npm. The demo uses synthetic model responses and runs locally after installation. It never contacts a model provider or fetches media URLs. The terminal shows what the destination receives. The mock model inputs are in [demo.mjs](demo.mjs).

| Scenario | Expected evidence |
| --- | --- |
| Customer reply contains one email | The customer gets the reply with the email replaced. |
| Reply contains one disallowed external image | The customer gets a generic failure. The image reference is withheld. |
| Structured response lacks the required order ID | Zero records reach the queue for that response. A valid control record reaches the queue with its email redacted. |
| Buffered stream ends with a prohibited image | Zero bytes of model output reach the customer. The host can deliver its own fallback. |

The script checks every expected result and exits with an error if one differs. This demo uses heuristic detection and covers the fixtures shown. Host applications remain responsible for access control and renderer security.
