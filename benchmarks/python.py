"""Synthetic Python core and stream benchmarks with no network or provider calls."""

from concurrent.futures import ThreadPoolExecutor
from math import ceil
import platform
import subprocess
import sys
from time import perf_counter
import tracemalloc

from llm_output_guard_lite import create_output_guard

SIZES = (256, 1024, 4096, 16384, 262144)


def quantiles(samples):
    sorted_samples = sorted(samples)
    return [round(sorted_samples[ceil(p * len(samples)) - 1] * 1000, 3) for p in (.5, .95, .99)]


def samples(operation, repetitions):
    for _ in range(15):
        operation()
    measured = []
    for _ in range(repetitions):
        start = perf_counter()
        operation()
        measured.append(perf_counter() - start)
    return quantiles(measured)


def scan_stream(guard, chunks):
    start = perf_counter()
    session = guard.stream()
    first = None
    for chunk in chunks:
        if session.push(chunk)["output"] and first is None:
            first = perf_counter() - start
    final = session.flush()
    if not final["summary"]["allowed"]:
        raise RuntimeError("Unexpected benchmark block")
    elapsed = perf_counter() - start
    return elapsed, elapsed if first is None else first


def main():
    print(platform.python_version(), platform.system(), platform.machine())
    guard = create_output_guard()
    print("check bytes p50/p95/p99 milliseconds")
    for size in SIZES:
        prefix = "Synthetic response with user@example.test. "
        text = (prefix + "Ordinary sample text. " * ceil(size / 22))[:size]
        assert len(text.encode()) == size
        print(size, samples(lambda: guard.check(text), 40 if size == SIZES[-1] else 300))
    print("creation", samples(create_output_guard, 300))
    json_guard = create_output_guard({"json": {"unquotedKeys": True, "trailingCommas": True}})
    print("JSON repair", samples(lambda: json_guard.repair_json('{name: "synthetic fixture", active: true,}'), 300))

    cold = [float(subprocess.check_output([sys.executable, "-c", "from time import perf_counter; t=perf_counter(); import llm_output_guard_lite; print(perf_counter()-t)"], text=True)) for _ in range(15)]
    print("fresh subprocess import", quantiles(cold))

    line = "Synthetic line for user@example.test.\n"
    print("stream bytes strategy MiB/s first-output p50/p95/p99 ms")
    for size in SIZES:
        data = (line * ceil(size / len(line)))[:size]
        chunks = [data[i:i + 128] for i in range(0, size, 128)]
        for streaming in ("BUFFERED", "INCREMENTAL", "PASSTHROUGH_AUDIT"):
            mode = "SHADOW_AUDIT" if streaming == "PASSTHROUGH_AUDIT" else "REDACT"
            policy = create_output_guard({"streaming": streaming, "mode": mode})
            repetitions = 12 if size == SIZES[-1] else 75
            for _ in range(5):
                scan_stream(policy, chunks)
            measurements = [scan_stream(policy, chunks) for _ in range(repetitions)]
            elapsed, first = zip(*measurements)
            print(size, streaming, round(size * repetitions / sum(elapsed) / 2**20, 2), quantiles(first))
            if size == SIZES[-1]:
                tracemalloc.start()
                scan_stream(policy, chunks)
                _, peak = tracemalloc.get_traced_memory()
                tracemalloc.stop()
                print("  peak traced bytes", peak)

    data = ("Synthetic response with user@example.test. " + "Ordinary sample text. " * 200)[:4096]
    count = 500
    for workers in (1, 4):
        def check(_):
            start = perf_counter()
            guard.check(data)
            return perf_counter() - start

        start = perf_counter()
        with ThreadPoolExecutor(max_workers=workers) as pool:
            timings = list(pool.map(check, range(count)))
        print("threads", workers, "responses/s", round(count / (perf_counter() - start)),
              "p50/p95/p99 ms", quantiles(timings))


if __name__ == "__main__":
    main()
