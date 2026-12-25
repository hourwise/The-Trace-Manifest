#!/usr/bin/env python3
# MIT License
#
# Copyright (c) 2026 The Trace Manifest
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
#
# trace-bench.py — standardized, zero-dependency local-AI benchmark client.
#
# Run directly:
#   curl -sSL https://thetracemanifest.com/scripts/trace-bench.py | \
#     python3 - --url http://127.0.0.1:8080/v1 --engine llama.cpp
#
# Submit the result to the community hub:
#   python3 trace-bench.py --url http://127.0.0.1:8080/v1 \
#     --engine llama.cpp --model qwen3-8b-q4 --submit
#
# The script sends two deterministic prompts (a short coding prompt and a
# longer-context synthesis prompt) to any OpenAI-compatible
# /v1/chat/completions endpoint and reports exact TTFT, prefill tok/s,
# decode tok/s, and token counts.  It only uses the Python 3 standard library.

import argparse
import hashlib
import http.client
import json
import os
import platform
import re
import shutil
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BENCHMARK_PROTOCOL = "trace-bench-v1"
DEFAULT_SUBMIT_URL = "https://thetracemanifest.com/api/benchmarks/submit"

SHORT_CODING_PROMPT = (
    "Write a Python function merge_intervals(intervals) that merges all "
    "overlapping or adjacent closed intervals and returns the merged list "
    "sorted by start. Include only the function and a short docstring."
)

LONG_CONTEXT_FILLER = (
    "Local inference pipelines move model weights from system memory or Vram "
    "into compute units while the KV cache grows with every decoded token. "
    "Quantisation reduces weight size but adds dequantisation work, and memory "
    "bandwidth usually sets the ceiling for single-stream token generation. "
)


def long_context_prompt(repetitions=42):
    """Deterministic longer-context prompt (~1.5–2.5k tokens depending on tokenizer)."""
    body = " ".join(
        "Record %02d: %s" % (index + 1, LONG_CONTEXT_FILLER.strip())
        for index in range(repetitions)
    )
    return (
        "You are reviewing a deterministic local-inference log.\n\n"
        + body
        + "\n\nIn one short paragraph, summarise what usually limits single-stream "
        "decode throughput for a local LLM, and name one way to reduce KV-cache "
        "memory. Be concise."
    )


def run_command(command, timeout=4.0):
    """Run a small detection command, returning stdout or None."""
    try:
        proc = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=timeout,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout:
            return proc.stdout
    except Exception:
        pass
    return None


def command_exists(name):
    return shutil.which(name) is not None


def detect_nvidia():
    if not command_exists("nvidia-smi"):
        return None
    out = run_command(
        [
            "nvidia-smi",
            "--query-gpu=name,memory.total,memory.used",
            "--format=csv,noheader,nounits",
        ]
    )
    if not out:
        return None
    cards = []
    for line in out.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) < 2 or not parts[0]:
            continue
        try:
            total_mib = float(parts[1])
        except ValueError:
            total_mib = 0.0
        try:
            used_mib = float(parts[2]) if len(parts) > 2 and parts[2] else 0.0
        except ValueError:
            used_mib = 0.0
        cards.append(
            {
                "name": parts[0],
                "vram_gib": round(total_mib / 1024.0, 1),
                "vram_used_gib": round(used_mib / 1024.0, 2),
            }
        )
    if not cards:
        return None
    return {
        "gpu_label": cards[0]["name"],
        "gpu_count": len(cards),
        "vram_gib": max(card["vram_gib"] for card in cards),
        "vram_used_gib": round(sum(card["vram_used_gib"] for card in cards), 2),
        "vendor": "NVIDIA",
    }


def _walk_json_strings(node, keys):
    found = []
    if isinstance(node, dict):
        for key, value in node.items():
            lowered = str(key).lower()
            if isinstance(value, str) and any(token in lowered for token in keys):
                found.append((lowered, value))
            elif isinstance(value, (dict, list)):
                found.extend(_walk_json_strings(value, keys))
    elif isinstance(node, list):
        for item in node:
            found.extend(_walk_json_strings(item, keys))
    return found


def detect_rocm():
    if not command_exists("rocm-smi"):
        return None
    out = run_command(["rocm-smi", "--showproductname", "--showmeminfo", "vram", "--json"])
    cards = []
    if out:
        try:
            data = json.loads(out)
            for key, card in data.items():
                if not isinstance(card, dict):
                    continue
                label = None
                for field in ("Card series", "Card model", "Card SKU", "card series", "card model"):
                    if isinstance(card.get(field), str) and card.get(field).strip():
                        label = card[field].strip()
                        break
                if label is None:
                    for lowered, value in _walk_json_strings(card, ("product", "model", "series")):
                        if value.strip():
                            label = value.strip()
                            break
                total = None
                for field, value in card.items():
                    lowered = str(field).lower()
                    if "vram" in lowered and "total" in lowered:
                        match = re.search(r"(\d+(?:\.\d+)?)", str(value))
                        if match:
                            total = float(match.group(1))
                            break
                vram_gib = 0.0
                if total is not None:
                    # rocm-smi reports bytes; convert to GiB.
                    vram_gib = round(total / (1024.0 ** 3), 1) if total > 1024 else round(total, 1)
                cards.append({"name": label or key, "vram_gib": vram_gib})
        except Exception:
            cards = []
    if not cards:
        text = run_command(["rocm-smi", "--showproductname"])
        if text:
            for line in text.splitlines():
                match = re.search(r"(?:Card series|Card model)\s*:\s*(.+)", line, re.I)
                if match:
                    cards.append({"name": match.group(1).strip(), "vram_gib": 0.0})
    if not cards:
        return None
    return {
        "gpu_label": cards[0]["name"],
        "gpu_count": len(cards),
        "vram_gib": max(card["vram_gib"] for card in cards) or None,
        "vram_used_gib": None,
        "vendor": "AMD",
    }


def detect_macos_gpu():
    if platform.system() != "Darwin":
        return None
    out = run_command(["system_profiler", "SPDisplaysDataType", "-json"], timeout=8.0)
    label = None
    chip = run_command(["sysctl", "-n", "machdep.cpu.brand_string"])
    if chip:
        chip = chip.strip()
    if out:
        try:
            data = json.loads(out)
            displays = data.get("SPDisplaysDataType") or []
            for item in displays:
                if not isinstance(item, dict):
                    continue
                for field in ("sppci_model", "_name", "spdisplays_chipset_model", "sppci_device_type"):
                    value = item.get(field)
                    if isinstance(value, str) and value.strip() and value.strip() != "spdisplays_gpu":
                        label = value.strip()
                        break
                if label:
                    break
        except Exception:
            label = None
    if not label:
        label = chip or "Apple Silicon GPU"
    if "Apple" not in label and chip and "Apple" in chip:
        label = chip
    return {
        "gpu_label": label,
        "gpu_count": 1,
        "vram_gib": None,  # filled from unified system memory for Apple Silicon
        "vram_used_gib": None,
        "vendor": "Apple",
    }


def detect_lspci_gpu():
    if not command_exists("lspci"):
        return None
    out = run_command(["lspci"], timeout=3.0)
    if not out:
        return None
    for line in out.splitlines():
        lowered = line.lower()
        if "vga" in lowered or "3d controller" in lowered or "display controller" in lowered:
            label = line.split(":", 2)[-1].strip()
            if label:
                return {
                    "gpu_label": label,
                    "gpu_count": 1,
                    "vram_gib": None,
                    "vram_used_gib": None,
                    "vendor": "unknown",
                }
    return None


def system_ram_gib():
    try:
        if platform.system() == "Darwin":
            out = run_command(["sysctl", "-n", "hw.memsize"])
            if out:
                return round(float(out.strip()) / (1024.0 ** 3), 1)
        elif platform.system() == "Linux" and os.path.exists("/proc/meminfo"):
            with open("/proc/meminfo", "r", encoding="utf-8") as handle:
                for line in handle:
                    if line.startswith("MemTotal:"):
                        kib = float(re.findall(r"(\d+)", line)[0])
                        return round(kib / (1024.0 * 1024.0), 1)
        elif platform.system() == "Windows":
            import ctypes

            class MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = MemoryStatusEx()
            status.dwLength = ctypes.sizeof(MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return round(status.ullTotalPhys / (1024.0 ** 3), 1)
    except Exception:
        pass
    try:
        return round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / (1024.0 ** 3), 1)
    except Exception:
        return None


def detect_cpu():
    if platform.system() == "Linux" and os.path.exists("/proc/cpuinfo"):
        try:
            with open("/proc/cpuinfo", "r", encoding="utf-8") as handle:
                for line in handle:
                    if line.lower().startswith("model name"):
                        return line.split(":", 1)[1].strip()
        except Exception:
            pass
    if platform.system() == "Darwin":
        out = run_command(["sysctl", "-n", "machdep.cpu.brand_string"])
        if out and out.strip():
            return out.strip()
        out = run_command(["sysctl", "-n", "hw.model"])
        if out and out.strip():
            return out.strip()
    proc = platform.processor().strip()
    if proc:
        return proc
    return platform.machine() or "Unknown CPU"


def detect_ram_spec():
    if not command_exists("dmidecode"):
        return None
    out = run_command(["dmidecode", "-t", "memory"], timeout=3.0)
    if not out:
        return None
    memory_type = None
    speed = None
    for line in out.splitlines():
        stripped = line.strip()
        if memory_type is None and stripped.startswith("Type:") and "Unknown" not in stripped:
            memory_type = stripped.split(":", 1)[1].strip()
        if speed is None and "Configured Memory Speed:" in stripped:
            value = stripped.split(":", 1)[1].strip()
            if value and "Unknown" not in value:
                speed = value
    if memory_type and speed:
        return "%s %s" % (memory_type, speed)
    return memory_type


def detect_os_family():
    system = platform.system().lower()
    if system == "darwin":
        return "macos"
    if system == "windows":
        return "windows"
    if system == "linux":
        return "linux"
    if system in ("freebsd", "openbsd", "netbsd", "dragonfly"):
        return "bsd"
    return system or "unknown"


def detect_gpu():
    for detector in (detect_nvidia, detect_rocm, detect_macos_gpu, detect_lspci_gpu):
        try:
            result = detector()
        except Exception:
            result = None
        if result:
            return result
    return {
        "gpu_label": "Unknown GPU",
        "gpu_count": 1,
        "vram_gib": None,
        "vram_used_gib": None,
        "vendor": "unknown",
    }


def normalize_chat_endpoint(base_url):
    base_url = (base_url or "http://127.0.0.1:8080/v1").strip()
    parsed = urllib.parse.urlparse(base_url)
    path = parsed.path.rstrip("/")
    if path.endswith("/chat/completions"):
        endpoint_path = path
    elif path.endswith("/v1") or re.search(r"/v\d+$", path):
        endpoint_path = path + "/chat/completions"
    else:
        endpoint_path = (path + "/v1/chat/completions") if path else "/v1/chat/completions"
    return urllib.parse.urlunparse(
        (parsed.scheme or "http", parsed.netloc, endpoint_path, "", "", "")
    )


def normalize_models_endpoint(base_url):
    endpoint = normalize_chat_endpoint(base_url)
    return endpoint[: -len("/chat/completions")] + "/models"


def http_post_json(url, payload, api_key=None, timeout=180.0):
    """Open a streaming-compatible HTTP POST and return (connection, response)."""
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port
    path = parsed.path or "/"
    if parsed.query:
        path = path + "?" + parsed.query
    if parsed.scheme == "https":
        context = ssl.create_default_context()
        connection = http.client.HTTPSConnection(host, port, timeout=timeout, context=context)
    else:
        connection = http.client.HTTPConnection(host, port, timeout=timeout)
    body = json.dumps(payload).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Accept": "text/event-stream, application/json",
        "User-Agent": "trace-bench.py/" + BENCHMARK_PROTOCOL,
    }
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    connection.request("POST", path, body=body, headers=headers)
    response = connection.getresponse()
    return connection, response


def estimate_tokens(text):
    return max(1, int(round(len(text) / 4.0)))


def run_streaming_prompt(endpoint, model, messages, max_tokens, api_key, timeout):
    base_payload = {
        "model": model,
        "messages": messages,
        "temperature": 0,
        "top_p": 1,
        "max_tokens": max_tokens,
        "stream": True,
    }
    payload = dict(base_payload)
    payload["stream_options"] = {"include_usage": True}

    connection = None
    response = None
    started = time.perf_counter()
    try:
        try:
            connection, response = http_post_json(endpoint, payload, api_key, timeout)
            if response.status in (400, 422):
                response.read()
                connection.close()
                payload = dict(base_payload)
                connection, response = http_post_json(endpoint, payload, api_key, timeout)
        except Exception:
            raise
        if response.status < 200 or response.status >= 300:
            error_body = response.read().decode("utf-8", errors="replace")[:500]
            raise RuntimeError("HTTP %s from endpoint: %s" % (response.status, error_body))

        content_parts = []
        usage = {}
        server_header = response.getheader("Server") or ""
        first_token_at = None
        chunks_received = 0
        while True:
            raw_line = response.readline()
            if not raw_line:
                break
            line = raw_line.decode("utf-8", errors="replace").strip()
            if not line:
                continue
            if line.startswith(":"):
                continue
            if line.startswith("data:"):
                data_text = line[5:].strip()
            else:
                # Some servers ignore stream=true and return a JSON document.
                data_text = line
            if data_text == "[DONE]":
                break
            try:
                chunk = json.loads(data_text)
            except Exception:
                continue
            if isinstance(chunk, dict) and isinstance(chunk.get("usage"), dict):
                usage = chunk["usage"]
            choices = chunk.get("choices") if isinstance(chunk, dict) else None
            if isinstance(choices, list) and choices:
                choice = choices[0] if isinstance(choices[0], dict) else {}
                delta = choice.get("delta") or {}
                text_piece = ""
                if isinstance(delta, dict):
                    text_piece = delta.get("content") or delta.get("reasoning_content") or ""
                if not text_piece and isinstance(choice.get("message"), dict):
                    text_piece = choice["message"].get("content") or ""
                if not text_piece and isinstance(choice.get("text"), str):
                    text_piece = choice["text"]
                if text_piece:
                    if first_token_at is None:
                        first_token_at = time.perf_counter()
                    content_parts.append(str(text_piece))
                    chunks_received += 1
            elif isinstance(chunk, dict) and chunk.get("choices") == []:
                continue
        finished = time.perf_counter()
        content = "".join(content_parts)

        prompt_text = "\n".join(str(message.get("content", "")) for message in messages)
        prompt_tokens = usage.get("prompt_tokens") if isinstance(usage, dict) else None
        completion_tokens = usage.get("completion_tokens") if isinstance(usage, dict) else None
        total_tokens = usage.get("total_tokens") if isinstance(usage, dict) else None
        if not isinstance(prompt_tokens, (int, float)) or prompt_tokens <= 0:
            prompt_tokens = estimate_tokens(prompt_text)
        if not isinstance(completion_tokens, (int, float)) or completion_tokens <= 0:
            completion_tokens = max(1, estimate_tokens(content) if content else chunks_received)
        if not isinstance(total_tokens, (int, float)) or total_tokens <= 0:
            total_tokens = int(prompt_tokens) + int(completion_tokens)

        ttft = max(0.0005, (first_token_at if first_token_at is not None else finished) - started)
        decode_seconds = max(0.0005, finished - (first_token_at if first_token_at is not None else started))
        prefill_tps = float(prompt_tokens) / ttft
        decode_tps = float(completion_tokens) / decode_seconds
        return {
            "prompt_tokens": int(prompt_tokens),
            "completion_tokens": int(completion_tokens),
            "total_tokens": int(total_tokens),
            "ttft_ms": round(ttft * 1000.0, 2),
            "prefill_tps": round(prefill_tps, 2),
            "decode_tps": round(decode_tps, 2),
            "elapsed_ms": round((finished - started) * 1000.0, 2),
            "response_chars": len(content),
            "response_sha256": hashlib.sha256(content.encode("utf-8")).hexdigest() if content else None,
            "server_header": server_header or None,
        }
    finally:
        try:
            if response is not None:
                response.close()
        except Exception:
            pass
        try:
            if connection is not None:
                connection.close()
        except Exception:
            pass


def fetch_models(endpoint_models_url, api_key, timeout=10.0):
    try:
        request = urllib.request.Request(endpoint_models_url, method="GET")
        request.add_header("User-Agent", "trace-bench.py/" + BENCHMARK_PROTOCOL)
        if api_key:
            request.add_header("Authorization", "Bearer " + api_key)
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload = json.loads(response.read().decode("utf-8", errors="replace"))
        data = payload.get("data") if isinstance(payload, dict) else None
        if isinstance(data, list) and data:
            first = data[0]
            if isinstance(first, dict) and first.get("id"):
                return str(first["id"])
    except Exception:
        pass
    return None


def positive_float(value):
    try:
        number = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError("must be a number")
    if number < 0:
        raise argparse.ArgumentTypeError("must be non-negative")
    return number


def parse_args(argv):
    parser = argparse.ArgumentParser(
        prog="trace-bench.py",
        description="Standardized 2-prompt local LLM benchmark client (OpenAI-compatible /v1/chat/completions).",
    )
    parser.add_argument("--url", default="http://127.0.0.1:8080/v1", help="OpenAI-compatible base URL (default: %(default)s)")
    parser.add_argument("--engine", default="llama-cpp", help="Inference engine slug (default: %(default)s)")
    parser.add_argument("--engine-version", default=os.environ.get("TRACE_ENGINE_VERSION", "unknown"), help="Engine version/build string")
    parser.add_argument("--model", default=None, help="Model name exposed by the endpoint (auto-detected from /v1/models when omitted)")
    parser.add_argument("--quant", default=None, help="Model quantisation format, e.g. Q4_K_M")
    parser.add_argument("--context", type=int, default=None, help="Context window/token count to report (default: measured max prompt tokens)")
    parser.add_argument("--kv-quant", default=None, help="KV-cache quantisation, e.g. q8_0")
    parser.add_argument("--launch-flags", default="", help="Optional launch flags string recorded with the result")
    parser.add_argument("--api-key", default=os.environ.get("OPENAI_API_KEY"), help="Optional bearer token for the local endpoint (never included in the payload)")
    parser.add_argument("--hardware-slug", default=None, help="Optional TRACE hardware_profiles slug")
    parser.add_argument("--gpu", default=None, help="Override detected GPU label")
    parser.add_argument("--gpu-count", type=int, default=None, help="Override detected GPU count")
    parser.add_argument("--vram", type=positive_float, default=None, help="Override detected VRAM per GPU in GiB")
    parser.add_argument("--vram-used", type=positive_float, default=None, help="Observed peak VRAM usage in GiB")
    parser.add_argument("--ram", type=positive_float, default=None, help="Override system RAM in GiB")
    parser.add_argument("--ram-used", type=positive_float, default=None, help="Observed peak system RAM usage in GiB")
    parser.add_argument("--ram-spec", default=None, help="RAM spec, e.g. 'DDR5-6000'")
    parser.add_argument("--cpu", default=None, help="Override detected CPU label")
    parser.add_argument("--os", dest="os_family", default=None, help="Override OS family (linux, windows, macos)")
    parser.add_argument("--handle", default=None, help="Optional submitter handle (no email addresses)")
    parser.add_argument("--timeout", type=float, default=180.0, help="Per-request timeout in seconds (default: %(default)s)")
    parser.add_argument("--submit", action="store_true", help="POST the JSON payload to the community hub")
    parser.add_argument("--submit-url", default=DEFAULT_SUBMIT_URL, help="Submission endpoint (default: %(default)s)")
    parser.add_argument("--pretty", action="store_true", default=True, help="Pretty-print JSON output (default: on)")
    parser.add_argument("--compact", action="store_true", help="Print compact single-line JSON")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(sys.argv[1:] if argv is None else argv)
    endpoint = normalize_chat_endpoint(args.url)
    models_endpoint = normalize_models_endpoint(args.url)

    gpu = detect_gpu()
    gpu_label = args.gpu or gpu.get("gpu_label") or "Unknown GPU"
    gpu_count = args.gpu_count or gpu.get("gpu_count") or 1
    ram_gib = args.ram if args.ram is not None else system_ram_gib()
    cpu_label = args.cpu or detect_cpu()
    ram_spec = args.ram_spec or detect_ram_spec() or ("%s GiB system RAM" % ram_gib if ram_gib else None)
    os_family = (args.os_family or detect_os_family()).lower()
    vram_gib = args.vram if args.vram is not None else gpu.get("vram_gib")
    if vram_gib is None and os_family == "macos" and ram_gib:
        # Apple Silicon uses unified memory.
        vram_gib = ram_gib
    vram_used_gib = args.vram_used if args.vram_used is not None else gpu.get("vram_used_gib")

    model = args.model or fetch_models(models_endpoint, args.api_key) or "local-model"

    prompts = [
        {
            "name": "short_coding",
            "messages": [
                {"role": "system", "content": "You are a concise deterministic coding assistant."},
                {"role": "user", "content": SHORT_CODING_PROMPT},
            ],
            "max_tokens": 192,
        },
        {
            "name": "long_context",
            "messages": [
                {"role": "system", "content": "You are a precise technical analyst. Answer only from the supplied log."},
                {"role": "user", "content": long_context_prompt()},
            ],
            "max_tokens": 128,
        },
    ]

    measurements = []
    for prompt in prompts:
        try:
            result = run_streaming_prompt(
                endpoint,
                model,
                prompt["messages"],
                prompt["max_tokens"],
                args.api_key,
                args.timeout,
            )
        except Exception as error:
            print("trace-bench: benchmark request failed (%s): %s" % (prompt["name"], error), file=sys.stderr)
            return 1
        result["prompt"] = prompt["name"]
        measurements.append(result)

    total_prompt_tokens = sum(item["prompt_tokens"] for item in measurements)
    total_completion_tokens = sum(item["completion_tokens"] for item in measurements)
    total_ttft_seconds = sum(item["ttft_ms"] / 1000.0 for item in measurements)
    total_decode_seconds = sum(
        item["completion_tokens"] / item["decode_tps"] for item in measurements if item["decode_tps"] > 0
    )
    total_elapsed_ms = round(sum(item["elapsed_ms"] for item in measurements), 2)
    prefill_tps = round(total_prompt_tokens / max(0.0005, total_ttft_seconds), 2)
    decode_tps = round(total_completion_tokens / max(0.0005, total_decode_seconds), 2)
    measured_context = max(item["prompt_tokens"] for item in measurements)
    context_tokens = int(args.context) if args.context else int(measured_context)
    model_label = model
    if args.quant and args.quant.lower() not in model_label.lower():
        model_label = "%s (%s)" % (model_label, args.quant)

    payload = {
        "hardware_slug": args.hardware_slug,
        "gpu_label": gpu_label,
        "gpu_count": int(gpu_count),
        "vram_gib": round(float(vram_gib), 1) if vram_gib else None,
        "system_ram_gib": round(float(ram_gib), 1) if ram_gib else None,
        "ram_spec": ram_spec,
        "cpu_label": cpu_label,
        "os_family": os_family,
        "engine_slug": args.engine,
        "engine_version": args.engine_version or "unknown",
        "model_name": model_label,
        "quant_format": args.quant,
        "context_tokens": context_tokens,
        "kv_quant": args.kv_quant,
        "prefill_tps": prefill_tps,
        "decode_tps": decode_tps,
        "vram_used_gib": round(float(vram_used_gib), 2) if vram_used_gib is not None else None,
        "ram_used_gib": round(float(args.ram_used), 2) if args.ram_used is not None else None,
        "launch_flags": args.launch_flags or "",
        "submission_mode": "cli_verified",
        "submitter_handle": args.handle,
        "benchmark_protocol": BENCHMARK_PROTOCOL,
        "endpoint": endpoint,
        "total_prompt_tokens": total_prompt_tokens,
        "total_completion_tokens": total_completion_tokens,
        "total_tokens": total_prompt_tokens + total_completion_tokens,
        "total_elapsed_ms": total_elapsed_ms,
        "measurements": measurements,
    }
    if not payload["vram_gib"]:
        # The submit API requires a positive VRAM value; keep a clear error if detection failed.
        print(
            "trace-bench: could not detect VRAM; pass --vram <GiB per GPU> to submit.",
            file=sys.stderr,
        )

    if args.compact:
        print(json.dumps(payload, separators=(",", ":")))
    else:
        print(json.dumps(payload, indent=2))

    if args.submit:
        try:
            data = json.dumps(payload).encode("utf-8")
            request = urllib.request.Request(
                args.submit_url,
                data=data,
                method="POST",
                headers={
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "User-Agent": "trace-bench.py/" + BENCHMARK_PROTOCOL,
                },
            )
            with urllib.request.urlopen(request, timeout=30.0) as response:
                receipt = json.loads(response.read().decode("utf-8", errors="replace"))
            print(json.dumps({"submission": receipt}, indent=2), file=sys.stderr)
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", errors="replace")[:500]
            print("trace-bench: submission failed (HTTP %s): %s" % (error.code, body), file=sys.stderr)
            return 1
        except Exception as error:
            print("trace-bench: submission failed: %s" % error, file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
