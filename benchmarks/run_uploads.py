"""Run the upload comparison against the isolated mediaflow-release-bench Compose project."""

import argparse
import csv
import json
import math
import os
import random
import statistics
import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path


HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
MIB = 1024 * 1024


def command(*args):
    return subprocess.check_output(args, text=True, encoding="utf-8").strip()


def read_env(path):
    return dict(line.strip().split("=", 1) for line in path.read_text(encoding="utf-8-sig").splitlines()
                if line.strip() and not line.lstrip().startswith("#"))


def capture_memory(container, finished, samples):
    while not finished.is_set():
        try:
            value = command("docker", "exec", container, "cat", "/sys/fs/cgroup/memory.current")
            samples.append((time.time_ns() // 1_000_000, int(value)))
        except (subprocess.CalledProcessError, ValueError):
            pass
        finished.wait(0.25)


def run_case(jmeter, settings, container, output, payload, mode, threads, attempts):
    output.mkdir()
    samples = []
    finished = threading.Event()
    poller = threading.Thread(target=capture_memory, args=(container, finished, samples), daemon=True)
    jtl = output / "samples.jtl"
    options = {
        "script": HERE / "upload.groovy",
        "payload": payload,
        "origin": "http://127.0.0.1:" + settings["MEDIAFLOW_API_PORT"],
        "variant": mode,
        "threads": threads,
        "loops": attempts // threads,
        "apiContainer": container,
        "output": output,
    }
    arguments = [
        "java", "-Xmx512m", "-Djava.awt.headless=true", "-jar", str(jmeter / "bin/ApacheJMeter.jar"),
        "-n", "-t", str(HERE / "upload.jmx"), "-l", str(jtl), "-j", str(output / "jmeter.log"),
        "-Jjmeter.save.saveservice.output_format=csv",
    ] + [f"-J{key}={value}" for key, value in options.items()]
    poller.start()
    try:
        with (output / "console.log").open("w", encoding="utf-8") as log:
            subprocess.run(arguments, check=True, timeout=480, stdout=log, stderr=subprocess.STDOUT,
                           env=os.environ | {"MEDIAFLOW_CREATOR_PASSWORD": settings["MEDIAFLOW_CREATOR_PASSWORD"]})
    finally:
        finished.set()
        poller.join(timeout=10)
        with (output / "memory.csv").open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(("timestamp_ms", "bytes"))
            writer.writerows(samples)

    with jtl.open(encoding="utf-8", newline="") as stream:
        rows = list(csv.DictReader(stream))
    startup_errors = [row["responseMessage"] for row in rows if row["label"] != "upload" and row["success"] != "true"]
    uploads = [row for row in rows if row["label"] == "upload"]
    if startup_errors or len(uploads) != attempts:
        raise RuntimeError(f"Invalid benchmark case {output.name}: {startup_errors}, attempted {len(uploads)}/{attempts}")
    good = [row for row in uploads if row["success"] == "true"]
    if not good:
        raise RuntimeError(f"No successful upload in {output.name}; see {jtl}.")

    before = json.loads((output / "before.json").read_text(encoding="utf-8"))
    after = json.loads((output / "after.json").read_text(encoding="utf-8"))
    first = min(int(row["timeStamp"]) for row in uploads)
    last = max(int(row["timeStamp"]) + int(row["elapsed"]) for row in uploads)
    elapsed = sorted(int(row["elapsed"]) for row in good)
    memories = [before["memoryBytes"], after["memoryBytes"]]
    memories.extend(value for timestamp, value in samples if before["timestampMs"] <= timestamp <= after["timestampMs"])
    return {
        "successes": len(good),
        "attempts": len(uploads),
        "errors_percent": (len(uploads) - len(good)) / len(uploads) * 100,
        "api_bytes_per_success": (after["rxBytes"] + after["txBytes"] - before["rxBytes"] - before["txBytes"]) / len(good),
        "p95_ms": elapsed[math.ceil(0.95 * len(elapsed)) - 1],
        "p99_ms": elapsed[math.ceil(0.99 * len(elapsed)) - 1],
        "uploads_per_second": len(good) * 1000 / max(1, last - first),
        "api_cpu_cores": (after["cpuMicroseconds"] - before["cpuMicroseconds"]) /
                         max(1, 1000 * (after["timestampMs"] - before["timestampMs"])),
        "api_peak_memory_mib": max(memories) / MIB,
    }


def summarize(rows):
    summary = []
    for size, concurrency in sorted({(row["size_mib"], row["concurrency"]) for row in rows}):
        pair = {"size_mib": size, "concurrency": concurrency}
        for mode in ("relay", "direct"):
            samples = [row for row in rows if
                       (row["size_mib"], row["concurrency"], row["mode"]) == (size, concurrency, mode)]
            measure_keys = ("api_bytes_per_success", "p95_ms", "p99_ms", "uploads_per_second",
                            "errors_percent", "api_cpu_cores", "api_peak_memory_mib")
            pair[mode] = {key: statistics.median(row[key] for row in samples) for key in measure_keys}
        pair["network_reduction_percent"] = 100 * (1 - pair["direct"]["api_bytes_per_success"] /
                                                  pair["relay"]["api_bytes_per_success"])
        summary.append(pair)
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=ROOT / ".mediaflow-data")
    parser.add_argument("--jmeter", type=Path, required=True, help="Path to the extracted JMeter installation.")
    parser.add_argument("--quick", action="store_true", help="Check the harness with four uploads per path.")
    args = parser.parse_args()
    data = args.data_root.resolve()
    jmeter = args.jmeter.resolve()
    if not (jmeter / "bin/ApacheJMeter.jar").is_file():
        parser.error("--jmeter must point to an extracted Apache JMeter distribution.")
    envfile = data / "mediaflow-release-bench.env"
    settings = read_env(envfile)
    compose = ("docker", "compose", "-f", str(ROOT / "deploy/compose.yml"), "--env-file", str(envfile),
               "-p", "mediaflow-release-bench")
    container = command(*compose, "ps", "-q", "api")
    if not container:
        raise RuntimeError("Start the benchmark deployment before running JMeter.")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    output = data / "benchmarks" / (stamp + ("-quick" if args.quick else ""))
    output.mkdir(parents=True)
    sizes = (8,) if args.quick else (8, 32)
    threads = (1,) if args.quick else (1, 4)
    rounds = 1 if args.quick else 3
    attempts = 4 if args.quick else 100
    metadata = {
        "utc_started": stamp,
        "docker": command("docker", "info", "--format", "{{.ServerVersion}} / {{.Architecture}} / {{.NCPU}} CPUs / {{.MemTotal}} bytes"),
        "api_image": command("docker", "inspect", "--format", "{{.Image}}", container),
        "mysql_image": command("docker", "inspect", "--format", "{{.Image}}", command(*compose, "ps", "-q", "mysql")),
        "minio_image": command("docker", "inspect", "--format", "{{.Image}}", command(*compose, "ps", "-q", "minio")),
        "jmeter": jmeter.name, "warmup_per_case": 8, "measured_attempts_per_case": attempts, "rounds": rounds,
    }
    (output / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    payloads = {}
    for size in sizes:
        path = output / f"payload-{size}MiB.bin"
        path.write_bytes(random.Random(20261202 + size).randbytes(size * MIB))
        payloads[size] = path
    rows = []
    print(f"Writing benchmark artifacts to {output}", flush=True)
    for round_number in range(1, rounds + 1):
        modes = ("relay", "direct") if round_number % 2 else ("direct", "relay")
        for size in sizes:
            for concurrency in threads:
                for mode in modes:
                    label = f"round-{round_number}_{size}MiB_c{concurrency}_{mode}"
                    result = run_case(jmeter, settings, container, output / label, payloads[size], mode, concurrency, attempts)
                    rows.append(result | {"round": round_number, "size_mib": size, "concurrency": concurrency, "mode": mode})
                    (output / "runs.json").write_text(json.dumps(rows, indent=2), encoding="utf-8")
                    print(f"{label}: {result['successes']}/{attempts}, P99 {result['p99_ms']} ms", flush=True)
    summary = summarize(rows)
    (output / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    for pair in summary:
        print(f"{pair['size_mib']} MiB c{pair['concurrency']}: API network reduction "
              f"{pair['network_reduction_percent']:.2f}%", flush=True)


if __name__ == "__main__":
    main()
