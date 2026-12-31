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


def proxy_opener() -> urllib.request.OpenerDirector:
    """Use the configured proxy for both POE and the Cloudflare Worker."""
    proxy_url = (
        os.environ.get("HTTPS_PROXY")
        or os.environ.get("https_proxy")
        or os.environ.get("HTTP_PROXY")
        or os.environ.get("http_proxy")
    )
    if not proxy_url:
        raise RuntimeError("PROXY_NOT_CONFIGURED: set the POE_PROXY_URL GitHub secret")
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
    )


def fetch_html(day: dt.date) -> str:
    """Fetch POE schedule using the configured proxy."""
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
            "Accept": "application/json, text/plain, */*",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
            "Origin": "https://github.com",
            "Authorization": f"Bearer {TOKEN}",
        },
        method="POST",
    )

    try:
        # Do not send the Worker import through the POE proxy.
        # Cloudflare blocks requests arriving from this proxy with HTTP 403/1010.
        direct_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with direct_opener.open(request, timeout=35) as response:
            status = response.status
            raw = response.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        excerpt = " ".join(raw.split())[:1000]
        raise RuntimeError(f"CLOUDFLARE_IMPORT_HTTP_{exc.code}: {excerpt}") from None
    except Exception as exc:
        raise RuntimeError(
            f"CLOUDFLARE_IMPORT_CONNECTION_FAILED: {type(exc).__name__}: {exc}"
        ) from None

    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        raise RuntimeError(
            f"CLOUDFLARE_IMPORT_INVALID_JSON: HTTP {status}; body={raw[:500]!r}"
        ) from None

    if not 200 <= status < 300:
        raise RuntimeError(f"CLOUDFLARE_IMPORT_HTTP_{status}: {data}")

    print(
        f"CLOUDFLARE_IMPORT_OK date={day.isoformat()} status={status} "
        f"response={json.dumps(data, ensure_ascii=False)}",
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
                    f"SCHEDULE_NOT_PUBLISHED date={day.isoformat()} "
                    f"response={json.dumps(result, ensure_ascii=False)}",
                    flush=True,
                )
        except Exception as exc:
            # Tomorrow's schedule may not have been published yet.
            # Keep the previously stored D1 schedule unchanged.
            if offset == 1:
                print(
                    f"TOMORROW_UNAVAILABLE date={day.isoformat()} "
                    f"detail={type(exc).__name__}: {exc}; "
                    "skipped without changing the stored schedule",
                    flush=True,
                )
                continue

            print(
                f"FAILED date={day.isoformat()} stage_detail={exc}",
                file=sys.stderr,
                flush=True,
            )
            failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
