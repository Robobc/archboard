<h1 align="center">Archboard</h1>

<p align="center"><b>Draw an AWS architecture. Break it with traffic and an AZ failure. Fix it. Then run it for real.</b></p>

<p align="center">
  <img alt="AWS services" src="https://img.shields.io/badge/AWS%20services-~40-ff9900">
  <img alt="Validation" src="https://img.shields.io/badge/validation-53%2F53%20passing-2f9e44">
  <img alt="Runs locally" src="https://img.shields.io/badge/runs-100%25%20local-1971c2">
  <img alt="License" src="https://img.shields.io/badge/license-MIT--0-868e96">
</p>

<p align="center"><img src="docs/demo.gif" alt="Archboard demo: load a template, simulate a spike, apply an Advisor fix, deploy to the AWS Emulator, trace and tear down" width="900"></p>

<p align="center"><sub>One minute, real app, no cuts. <a href="docs/demo.mp4">Full-quality MP4</a> · <a href="docs/hero.png">Screenshot</a></sub></p>

Most architecture diagrams are drawings. Archboard turns yours into evidence. It knows each service's documented
quotas, capacity and prices, so it can tell you **which service fails first, at what load, and what the fix costs**
before you build anything. Then it deploys the same design to the [AWS Emulator](https://github.com/aws/aws-emulator)
on your laptop, where real Lambda code runs against real AWS APIs, and lets you trace, load test and inject faults.

It answers questions like:

- Does a 5× spike degrade gracefully, or do client retries turn it into an outage?
- What happens when an Availability Zone goes down, or 600,000 IoT devices reconnect at once?
- Is the design wired and permissioned correctly, and do its DLQs, throttling and retries actually work?
- Which AWS Well-Architected best practices does it miss?

## What you can do

| | |
|---|---|
| 🎨 **Design** | A canvas with about 40 AWS services: Lambda, ECS, EKS, EC2, API Gateway, ALB, SQS, SNS, EventBridge, Kinesis, MSK, DynamoDB, Aurora/RDS, ElastiCache, S3, Bedrock, AgentCore, IoT Core and more. Start from templates: serverless API, three-tier web app, event-driven orders, GenAI chat, AgentCore agent, stream processing, a 50,000-device IoT fleet, a 25-service e-commerce backend or a 66-service multi-domain platform. |
| 📈 **Simulate** | Steady, ramp, spike and wave traffic, an optional AZ loss, and three client retry modes. Per service: throughput, success rate, p99, backlog, throttling, cold starts, scaling and cost, with the bottleneck named. |
| 🩺 **Advise** | About 40 built-in design and simulation checks, each with a one-click fix. Optionally, an AI-run **Well-Architected review** against the live AWS documentation, with official best-practice IDs. |
| 🚀 **Deploy & test** | Creates every resource in the AWS Emulator (least-privilege IAM, networking, Lambda with real code, event sources, API routes, IoT rules), then runs a **live trace**, **load tests**, **logs**, **X-Ray traces**, **metrics**, **fault tests** (poison message to DLQ, concurrency burst, error propagation) and a **teardown** that proves nothing is left. |
| 🗂️ **Keep** | Your architectures autosave, with a history of every simulation, deploy, trace, test and review. |

## Quick start

```bash
git clone https://github.com/Robobc/archboard.git && cd archboard
npm install
npm run dev        # http://127.0.0.1:5317
```

That's enough for **Design**, **Simulate** and the built-in **Advisor** checks.

**To deploy and test**, install the [AWS Emulator](https://github.com/aws/aws-emulator), then in a second terminal:

```bash
npm run emulator   # https://127.0.0.1:9297, or press "Start on loopback" in the Deploy view
```

Archboard finds the binary at `$EMULATOR_BIN`, `~/.local/aws-emulator/opt/aws-emulator/bin/aws-emulator` or
`/usr/bin/aws-emulator`.

**For a production build**: `npm run build && node server/serve.mjs` (http://127.0.0.1:8080).

## Well-Architected review (optional, bring your own model)

The review runs AWS's open-source
[`aws-well-architected-review`](https://github.com/aws/agent-toolkit-for-aws/tree/main/plugins/aws-core/skills/aws-well-architected-review)
skill (Apache-2.0, vendored in `server/wafr/skill/`). It reads the framework and best-practice pages from the live AWS
documentation, writes a report, and Archboard turns its findings into one-click fixes. Configure any of these before
starting Archboard; without one, the review panel tells you what to set and everything else works as usual.

| Provider | Set | Default models (override with) |
|---|---|---|
| Anthropic | `ANTHROPIC_API_KEY` | `claude-sonnet-4-5` (`ARCHBOARD_ANTHROPIC_MODELS`) |
| OpenAI | `OPENAI_API_KEY` (and `OPENAI_BASE_URL` for a compatible endpoint) | `gpt-5` (`ARCHBOARD_OPENAI_MODELS`) |
| Amazon Bedrock | AWS credentials, `ARCHBOARD_BEDROCK_MODELS`, optional `ARCHBOARD_BEDROCK_REGION` | none: list the model or inference profile IDs you have access to |

```bash
ANTHROPIC_API_KEY=sk-ant-... npm run dev
ARCHBOARD_BEDROCK_MODELS=eu.anthropic.claude-sonnet-4-6 AWS_REGION=eu-central-1 npm run dev
```

The model needs tool use. The review only has the skill's own files, a reader limited to
`docs.aws.amazon.com/wellarchitected`, and file tools confined to its working folder: no shell, no other network.
A quick review takes a few minutes and around a million input tokens, because the skill's instructions are resent
every turn; pillar and full reviews cost many times that. Every cited best-practice ID is checked against the index
the skill read, and every proposed fix is re-validated in the browser before it's offered.

## How accurate is it?

Archboard is a **capacity and behaviour model**, not a benchmark. It's most reliable where **documented AWS quotas
and rules** decide the answer, and least reliable on numbers that depend on your code. Every value in the inspector
is labelled **AWS documented**, **assumption** or **your input**.

| Part | Grounded in | Confidence |
|---|---|---|
| Service quotas: Lambda concurrency and scaling, API Gateway throttle, Kinesis shards, SQS → Lambda scaling, DynamoDB on-demand, IoT Core, Bedrock and AgentCore | AWS documentation, checked by `npm run validate` | **High** (account defaults) |
| Which service fails first, and at what load | Follows from quotas and the design | **High**, the most useful output |
| Client retries (SDK standard mode) | AWS SDK documentation | **High** for volume, **medium** for timing |
| Failover after an AZ loss (RDS Multi-AZ, Aurora, IoT reconnects) | AWS documented ranges | **Medium** |
| Unit prices | AWS Price List API, us-east-1 | **High** per unit |
| Per-instance throughput (EC2, ECS, EKS, RDS classes, caches) | Planning assumptions: AWS doesn't publish these | **Low until you enter numbers from your own load test** |
| Latencies and the p99 curve | Typical figures | **Low**: read p99 as "rising or not" |

Not modelled, so real systems can fail earlier: hot partition keys, payload sizes for most services, per-AZ
imbalance, random burstiness, and connection pools outside RDS.

**In the emulator**, behaviour is real and performance isn't. Lambda code really runs (cold starts, timeouts,
errors, reserved concurrency), SQS redrive, SNS and EventBridge fan-out, event source mappings, IoT rules, IAM
permissions, logs, metrics and traces all behave like AWS. ECS tasks and EC2 software don't execute, Bedrock returns
a constant reply, and the emulator serves at most 16 requests at once, so load tests measure correctness, not speed.

## Tested

`npm run validate` runs 53 checks and writes the scorecard to [`docs/validation.md`](docs/validation.md): what was
expected, what was measured, and the AWS source for each. **Latest run: 53 of 53 passed.**

| Group | What it checks |
|---|---|
| Consistency (10) | Every template under seven scenarios, at every step and service: no negative values, served ≤ offered and ≤ capacity, success within 0–100%, more capacity never lowers success |
| Documented behaviour (13) | One scenario per AWS rule: Lambda throughput and scaling rate, API Gateway throttle, Kinesis shard limits, SQS → Lambda scaling, DynamoDB warm throughput, RDS and Aurora failover, SDK retries, IoT Core quotas |
| Benchmarks (2) | Lambda cold start against published *lambda-perf* data; DynamoDB latency |
| Engine speed (6) | A 10-minute spike simulation: 20 ms for 25 services, 121 ms for 200 |
| Deploy, load, behaviour, teardown (22) | Large templates deploy with no failed calls, every trace probe passes, DLQs and throttling behave as documented, teardown leaves nothing |

`npm run validate -- --sim-only` skips the emulator. Other tests are listed in [`docs/validation.md`](docs/validation.md).

## Security

- **Local only by design.** The dev server, the production server and the emulator bind to `127.0.0.1`. The API
  refuses non-loopback `Host` headers (DNS rebinding), cross-origin requests, and writes without its custom header.
- **No sign-in.** Archboard is a single-user local tool. Don't expose it on a network without putting your own
  authentication in front of it.
- **Nothing leaves your machine** except Well-Architected review calls to the model provider you configured, and the
  review's reads of AWS documentation.
- **Generated resources go only to the emulator.** Generated Lambda code honours test markers only (sleep, fail, poison).

## Code layout

| Path | What it holds |
|---|---|
| `src/model/` | Service catalog (fields, quotas, capacity, latency, cost, AZ behaviour), templates and reference designs |
| `src/sim/engine.ts` | The simulation engine |
| `src/advisor/` | Built-in checks, and merging review findings with fix validation |
| `src/components/` | UI: canvas, inspector, simulate, Advisor, review, deploy and test views |
| `server/api.mjs` | The API, mounted on Vite in dev and on `server/serve.mjs` in production |
| `server/deploy.mjs`, `server/test.mjs` | Design → emulator API calls, trace, load, logs, metrics, faults, teardown |
| `server/wafr/` | The review agent, its sandboxed tools, model providers (`llm.mjs`) and the vendored skill |
| `tests/` | Validation suite and other tests |
| `scripts/` | Emulator launcher, screenshot and demo recorders |
| `docs/` | Validation scorecard, emulator service comparison |

## License

MIT-0, see [LICENSE](LICENSE). The vendored Well-Architected review skill is Apache-2.0, see
`server/wafr/skill/LICENSE` and `NOTICE`.
