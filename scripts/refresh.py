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


def import_html(day: dt.date, html: str) -> dict:
    body = json.dumps(
        {"date": day.isoformat(), "html": html},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")

    request = urllib.request.Request(
        f"{API_BASE}/api/import",
        data=body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Authorization": f"Bearer {TOKEN}",
        },
        method="POST",
    )

    try:
        # The proxy is required for poe.pl.ua only. Bypass it for our
        # Cloudflare Worker import request to avoid proxy-IP edge blocking.
        direct_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with direct_opener.open(request, timeout=35) as response:
            status = response.status
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        excerpt = " ".join(raw.split())[:1000]
        raise RuntimeError(f"CLOUDFLARE_IMPORT_HTTP_{exc.code}: {excerpt}") from None
    except Exception as exc:
        raise RuntimeError(f"CLOUDFLARE_IMPORT_CONNECTION_FAILED: {type(exc).__name__}: {exc}") from None

    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        raise RuntimeError(f"CLOUDFLARE_IMPORT_INVALID_JSON: HTTP {status}; body={raw[:500]!r}") from None

    if not 200 <= status < 300:
        raise RuntimeError(f"CLOUDFLARE_IMPORT_HTTP_{status}: {data}")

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
                    f"SCHEDULE_NOT_PUBLISHED date={day.isoformat()} response={json.dumps(result, ensure_ascii=False)}",
                    flush=True,
                )
        except Exception as exc:
            # POE may temporarily return 522 for the next day or may not have
            # published tomorrow's schedule yet. Do not fail a successful
            # today's refresh because of that; keep the existing D1 data.
            if offset == 1:
                print(
                    f"TOMORROW_UNAVAILABLE date={day.isoformat()} detail={type(exc).__name__}: {exc}; "
                    "skipped without changing the stored schedule",
                    flush=True,
                )
                continue

            print(f"FAILED date={day.isoformat()} stage_detail={exc}", file=sys.stderr, flush=True)
            failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
