import datetime as dt
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

POE_ENDPOINT = "https://www.poe.pl.ua/customs/newgpv-info.php"
POE_PAGE = "https://www.poe.pl.ua/"
API_BASE = os.environ["SVITLO_API_URL"].rstrip("/")
TOKEN = os.environ["SVITLO_IMPORT_TOKEN"]


def fetch_html(day: dt.date) -> str:
    """Use curl with the same URL-encoded POST body and headers as the working CMD test."""
    date_text = day.strftime("%d-%m-%Y")
    json_value = json.dumps({"date_in": date_text}, separators=(",", ":"))
    payload = "seldate=" + urllib.parse.quote(json_value, safe="")

    args = [
        "curl",
        "--silent",
        "--show-error",
        "--max-time", "35",
        "--write-out", "\n__SVITLO_HTTP_STATUS__:%{http_code}",
        "--request", "POST",
        POE_ENDPOINT,
        "--header", "Content-Type: application/x-www-form-urlencoded; charset=UTF-8",
        "--header", "Origin: https://www.poe.pl.ua",
        "--header", f"Referer: {POE_PAGE}",
        "--data-raw", payload,
    ]

    result = subprocess.run(
        args,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=os.environ.copy(),
        timeout=45,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or f"curl exit code {result.returncode}"
        raise RuntimeError(f"POE_CURL_FAILED: {detail}")

    marker = "\n__SVITLO_HTTP_STATUS__:"
    if marker not in result.stdout:
        raise RuntimeError("POE_CURL_FAILED: HTTP status marker missing")

    html, status_text = result.stdout.rsplit(marker, 1)
    status_text = status_text.strip()
    if status_text != "200":
        excerpt = " ".join(html.split())[:800]
        raise RuntimeError(f"POE_FETCH_HTTP_{status_text}: {excerpt}")

    if "gpv-periods" not in html:
        excerpt = " ".join(html.split())[:500]
        raise RuntimeError(f"POE_FETCH_NO_SCHEDULE: {excerpt}")

    print(f"POE_FETCH_OK date={day.isoformat()} html_bytes={len(html.encode('utf-8'))}", flush=True)
    return html


def cloudflare_request(url: str, method: str = "GET", body: bytes | None = None) -> tuple[int, str]:
    """Call our Worker directly (never through the POE proxy) using curl."""
    args = [
        "curl",
        "--silent",
        "--show-error",
        "--noproxy", "*",
        "--max-time", "35",
        "--write-out", "\n__SVITLO_HTTP_STATUS__:%{http_code}",
        "--request", method,
        url,
        "--header", "Accept: application/json",
        "--header", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    ]
    if body is not None:
        args.extend([
            "--header", "Content-Type: application/json; charset=utf-8",
            "--header", f"Authorization: Bearer {TOKEN}",
            "--data-binary", "@-",
        ])

    result = subprocess.run(
        args,
        input=body,
        capture_output=True,
        text=False,
        env=os.environ.copy(),
        timeout=45,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"CLOUDFLARE_CURL_FAILED: {detail or result.returncode}")

    marker = b"\n__SVITLO_HTTP_STATUS__:"
    if marker not in result.stdout:
        raise RuntimeError("CLOUDFLARE_DIAGNOSTIC_FAILED: HTTP status marker missing")

    raw, status_bytes = result.stdout.rsplit(marker, 1)
    status = int(status_bytes.strip() or b"0")
    return status, raw.decode("utf-8", errors="replace")


def import_html(day: dt.date, html: str) -> dict:
    # First test the public health endpoint from the same GitHub runner.
    health_status, health_body = cloudflare_request(f"{API_BASE}/api/health")
    print(
        f"CLOUDFLARE_HEALTH status={health_status} body={' '.join(health_body.split())[:500]}",
        flush=True,
    )
    if not 200 <= health_status < 300:
        raise RuntimeError(f"CLOUDFLARE_HEALTH_HTTP_{health_status}: {' '.join(health_body.split())[:800]}")

    body = json.dumps(
        {"date": day.isoformat(), "html": html},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")

    status, raw = cloudflare_request(f"{API_BASE}/api/import", method="POST", body=body)
    excerpt = " ".join(raw.split())[:1000]
    if not 200 <= status < 300:
        raise RuntimeError(f"CLOUDFLARE_IMPORT_HTTP_{status}: {excerpt}")

    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        raise RuntimeError(f"CLOUDFLARE_IMPORT_INVALID_JSON: HTTP {status}; body={raw[:500]!r}") from None

    print(
        f"CLOUDFLARE_IMPORT_OK date={day.isoformat()} status={status} response={json.dumps(data, ensure_ascii=False)}",
        flush=True,
    )
    return data


def main() -> int:
    today = dt.datetime.now(ZoneInfo("Europe/Kyiv")).date()
    failed = False

    for offset in (0, 1):
        day = today + dt.timedelta(days=offset)
        try:
            html = fetch_html(day)
            result = import_html(day, html)
            if result.get("ok") is False:
                print(
                    f"CLOUDFLARE_IMPORT_NOT_PUBLISHED date={day.isoformat()} response={json.dumps(result, ensure_ascii=False)}",
                    flush=True,
                )
        except Exception as exc:
            print(f"FAILED date={day.isoformat()} stage_detail={exc}", file=sys.stderr, flush=True)
            failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
