import datetime as dt
import json
import os
import subprocess
import sys
import urllib.request
from zoneinfo import ZoneInfo

POE_ENDPOINT = "https://www.poe.pl.ua/customs/newgpv-info.php"
POE_PAGE = "https://www.poe.pl.ua/"
API_BASE = os.environ["SVITLO_API_URL"].rstrip("/")
TOKEN = os.environ["SVITLO_IMPORT_TOKEN"]


def fetch_html(day: dt.date) -> str:
    """Fetch the schedule with curl, matching the successful Windows CMD request."""
    date_text = day.strftime("%d-%m-%Y")
    payload = (
        'seldate={"date_in":"' + date_text + '"}'
    )

    env = os.environ.copy()
    # curl uses these proxy variables automatically. Do not print their values:
    # they contain proxy credentials.
    args = [
        "curl",
        "--silent",
        "--show-error",
        "--location",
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
        env=env,
        timeout=45,
        check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or f"curl exit code {result.returncode}"
        raise RuntimeError(f"POE request failed: {detail}")

    marker = "\n__SVITLO_HTTP_STATUS__:"
    if marker not in result.stdout:
        raise RuntimeError("Could not determine POE HTTP status")

    html, status_text = result.stdout.rsplit(marker, 1)
    status_text = status_text.strip()
    if status_text != "200":
        # Keep diagnostics useful without dumping a full page or credentials.
        excerpt = " ".join(html.split())[:600]
        raise RuntimeError(f"POE HTTP {status_text}; response: {excerpt}")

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

    with urllib.request.urlopen(request, timeout=35) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    today = dt.datetime.now(ZoneInfo("Europe/Kyiv")).date()
    failed = False

    for offset in (0, 1):
        day = today + dt.timedelta(days=offset)
        try:
            html = fetch_html(day)
            if "gpv-periods" not in html:
                if offset == 1:
                    print(f"{day.isoformat()}: schedule not published yet; skipped")
                    continue
                raise RuntimeError("Today's POE response does not contain gpv-periods")

            result = import_html(day, html)
            print(json.dumps(
                {"date": day.isoformat(), "import": result},
                ensure_ascii=False,
            ))
        except Exception as exc:
            print(f"{day.isoformat()}: {type(exc).__name__}: {exc}", file=sys.stderr)
            failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
