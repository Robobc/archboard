# Archboard validation scorecard

Run 2026-11-26 09:20 UTC. **53 of 53 checks passed.** Regenerate with `npm run validate` (simulation only: `npm run validate -- --sim-only`).

Deploy and load results come from the AWS Emulator on one machine: they show behaviour, not AWS performance.

| Group | Passed |
|---|---|
| Consistency | 10 / 10 |
| Documented behaviour | 13 / 13 |
| Benchmarks | 2 / 2 |
| Engine speed | 6 / 6 |
| Deploy | 6 / 6 |
| Load | 9 / 9 |
| Emulator vs AWS behaviour | 4 / 4 |
| Teardown | 3 / 3 |

## Consistency

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | medium (25 services, 7 scenarios) | 0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1] | 0 violations |  |
| ✅ | large (66 services, 7 scenarios) | 0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1] | 0 violations |  |
| ✅ | stress (200 services, 7 scenarios) | 0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1] | 0 violations |  |
| ✅ | stress: doubling the bottleneck (Handler 34) | success rate does not fall | 96.23% → 97.28% |  |
| ✅ | iot-5k (8 services, 7 scenarios) | 0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1] | 0 violations |  |
| ✅ | iot-5k: doubling the bottleneck (IoT Core) | success rate does not fall | 100.00% → 100.00% |  |
| ✅ | iot-50k (8 services, 7 scenarios) | 0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1] | 0 violations |  |
| ✅ | iot-50k: doubling the bottleneck (IoT Core) | success rate does not fall | 88.89% → 100.00% |  |
| ✅ | iot-600k (8 services, 7 scenarios) | 0 violations: non-negative, served + dropped ≤ offered, served ≤ capacity, success in [0, 1] | 0 violations |  |
| ✅ | iot-600k: doubling the bottleneck (IoT Core) | success rate does not fall | 18.52% → 37.04% |  |

## Documented behaviour

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | Lambda: 1,000 concurrency at 200 ms serves 5,000 req/s | 5,000 req/s (±1%) | 5,000 req/s | [source](https://docs.aws.amazon.com/lambda/latest/dg/lambda-concurrency.html) |
| ✅ | Lambda: concurrency grows ≤ 1,000 per 10 s | ≤ 500 new environments per 5 s step | 500 per step | [source](https://docs.aws.amazon.com/lambda/latest/dg/scaling-behavior.html) |
| ✅ | API Gateway: 12,000 req/s offered settles at the 10,000 req/s throttle | 10,000 req/s (±1%) | 10,000 req/s | [source](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html) |
| ✅ | Kinesis: 2 shards of 1 KB records take 2,000 records/s | 2,000 records/s | 2,000 records/s | [source](https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html) |
| ✅ | Kinesis: 2 shards of 4 KB records are bound by 1 MB/s per shard | 512 records/s (2 MiB/s ÷ 4 KB) | 512 records/s | [source](https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html) |
| ✅ | SQS → Lambda: concurrency grows ≤ 300 per minute | ≤ 300 concurrent invokes added per minute | 300 per minute | [source](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html) |
| ✅ | DynamoDB on-demand: a 10× write spike from 1,000/s caps at the 4,000/s warm throughput | 4,000 writes/s (max of 4,000 and 2 × 1,000) | 4,000 writes/s | [source](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html) |
| ✅ | postgres Multi-AZ: failover gap after an AZ loss | 60–120 s | 90 s | [source](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html) |
| ✅ | aurora-postgresql Multi-AZ: failover gap after an AZ loss | 0–30 s | 30 s | [source](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html) |
| ✅ | SDK standard retries: extra calls ≤ 2 per first attempt | retry calls ≤ 2 × first attempts | 56.78 retries for 1,000 first attempts | [source](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html) |
| ✅ | IoT Core: 300,000 devices every 10 s (30,000 msg/s) are throttled to the publish quota | 20,000 msg/s | 20,000 msg/s | [source](https://docs.aws.amazon.com/general/latest/gr/iot-core.html) |
| ✅ | IoT Core: 600,000 devices against the 500,000 connection quota | 500,000 connected; 10,000 × 5/6 = 8,333 msg/s | 500,000 connected; 8,333 msg/s | [source](https://docs.aws.amazon.com/general/latest/gr/iot-core.html) |
| ✅ | IoT Core: 99,000 devices dropped by an AZ loss reconnect at 3,000/s | about 33 s (±1 step) | 30 s | [source](https://docs.aws.amazon.com/general/latest/gr/iot-core.html) |

## Benchmarks

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | Lambda cold start default vs a measured Node.js 22 hello-world init | ≥ 133 ms (a real function loads more than hello-world) and ≤ 1 s | 300 ms | [source](https://github.com/maxday/lambda-perf) (data/2026/2026-11-25.json, nodejs22.x x86_64 512 MB) |
| ✅ | DynamoDB base latency | single-digit milliseconds | 6 ms | [source](https://aws.amazon.com/dynamodb/) |

## Engine speed

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | medium (25 services), 10-minute spike run | < 1000 ms | 20 ms |  |
| ✅ | large (66 services), 10-minute spike run | < 1000 ms | 57 ms |  |
| ✅ | stress (200 services), 10-minute spike run | < 3000 ms | 121 ms |  |
| ✅ | iot-5k (8 services), 10-minute spike run | < 1000 ms | 3 ms |  |
| ✅ | iot-50k (8 services), 10-minute spike run | < 1000 ms | 2 ms |  |
| ✅ | iot-600k (8 services), 10-minute spike run | < 1000 ms | 3 ms |  |

## Deploy

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | medium: deploy (25 services) | no failed API calls; anything not emulated is labelled as modelled | 52 ok, 0 failed, 6 modelled in 8.5 s |  |
| ✅ | medium: live trace | every probe passes; known emulator gaps are warnings | 26 passed, 0 failed, 1 warnings |  |
| ✅ | large: deploy (66 services) | no failed API calls; anything not emulated is labelled as modelled | 132 ok, 0 failed, 10 modelled in 36.1 s |  |
| ✅ | large: live trace | every probe passes; known emulator gaps are warnings | 60 passed, 0 failed, 7 warnings |  |
| ✅ | iot-50k: deploy (8 services) | no failed API calls; anything not emulated is labelled as modelled | 15 ok, 0 failed, 3 modelled in 17.2 s |  |
| ✅ | iot-50k: live trace | every probe passes; known emulator gaps are warnings | 8 passed, 0 failed, 0 warnings |  |

## Load

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | medium: 50 req/s for 10 s into Shop API | ≥ 99% succeed | sent 500, ok 100.0%, achieved 50 req/s, held back 0 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 25 ms, worst p99 58 ms |  |
| ✅ | medium: 200 req/s for 10 s into Shop API | ≥ 99% succeed | sent 1995, ok 100.0%, achieved 200 req/s, held back 5 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 45 ms, worst p99 67 ms |  |
| ✅ | medium: 1000 req/s for 10 s into Shop API | no crash; result recorded as this machine's baseline | sent 1581, ok 100.0%, achieved 158 req/s, held back 8419 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 57 ms, worst p99 67 ms |  |
| ✅ | large: 50 req/s for 10 s into API 1 | ≥ 99% succeed | sent 500, ok 100.0%, achieved 50 req/s, held back 0 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 25 ms, worst p99 59 ms |  |
| ✅ | large: 200 req/s for 10 s into API 1 | ≥ 99% succeed | sent 1995, ok 100.0%, achieved 200 req/s, held back 5 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 45 ms, worst p99 56 ms |  |
| ✅ | large: 1000 req/s for 10 s into API 1 | no crash; result recorded as this machine's baseline | sent 1577, ok 100.0%, achieved 158 req/s, held back 8423 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 57 ms, worst p99 63 ms |  |
| ✅ | iot-50k: 50 req/s for 10 s into IoT Core | ≥ 99% succeed | sent 500, ok 100.0%, achieved 50 req/s, held back 0 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 3 ms, worst p99 60 ms |  |
| ✅ | iot-50k: 200 req/s for 10 s into IoT Core | ≥ 99% succeed | sent 2000, ok 100.0%, achieved 200 req/s, held back 0 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 5 ms, worst p99 77 ms |  |
| ✅ | iot-50k: 1000 req/s for 10 s into IoT Core | no crash; result recorded as this machine's baseline | sent 9850, ok 100.0%, achieved 985 req/s, held back 0 (emulator limit), emulator-busy 0, throttled 0, 5xx 0, other 0, p50 16 ms, worst p99 229 ms |  |

## Emulator vs AWS behaviour

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | medium: poison on Fulfilment queue | behaves as AWS documents | pass: The poison message reached the DLQ after 31 s and the 9 good messages were processed. Partial batch failures kept the good ones out of the retries. |  |
| ✅ | medium: burst on Cart | behaves as AWS documents | pass: The 50-execution cap held: callers beyond it got throttled immediately. Synchronous callers must retry with backoff; event sources retry for you. |  |
| ✅ | medium: errors on Shop API | behaves as AWS documents | pass: The failure surfaced to the caller as a 5xx, and each one is in the Logs tab with its stack trace. Check that the client retries only idempotent calls. |  |
| ✅ | large: poison on Work queue 1 | behaves as AWS documents | pass: The poison message reached the DLQ after 31 s and the 9 good messages were processed. Partial batch failures kept the good ones out of the retries. |  |

## Teardown

| | Check | Expected | Measured | Source |
|---|---|---|---|---|
| ✅ | medium: teardown | every created resource deleted, nothing left behind (known emulator gaps reported, not failed) | 35 deleted, 0 failed, 0 known emulator gaps in 11.3 s; nothing left |  |
| ✅ | large: teardown | every created resource deleted, nothing left behind (known emulator gaps reported, not failed) | 83 deleted, 0 failed, 0 known emulator gaps in 14.7 s; nothing left |  |
| ✅ | iot-50k: teardown | every created resource deleted, nothing left behind (known emulator gaps reported, not failed) | 11 deleted, 0 failed, 0 known emulator gaps in 3.2 s; nothing left |  |
