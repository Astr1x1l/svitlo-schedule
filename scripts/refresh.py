import datetime as dt
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

POE_ENDPOINT = "https://www.poe.pl.ua/customs/newgpv-info.php"
POE_PAGE = "https://www.poe.pl.ua/"
API_BASE = os.environ["SVITLO_API_URL"].rstrip("/")
TOKEN = os.environ["SVITLO_IMPORT_TOKEN"]


def fetch_html(day: dt.date) -> str:
    # Keep the same compact JSON payload and headers as the successful curl request.
    date_text = day.strftime("%d-%m-%Y")
    payload = urllib.parse.urlencode(
        {"seldate": json.dumps({"date_in": date_text}, separators=(",", ":"))}
    ).encode("utf-8")

    request = urllib.request.Request(
        POE_ENDPOINT,
        data=payload,
        headers={
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "Origin": "https://www.poe.pl.ua",
            "Referer": POE_PAGE,
            "User-Agent": "curl/8.13.0",
        },
        method="POST",
    )

    # urllib automatically uses HTTPS_PROXY / HTTP_PROXY from the GitHub Actions environment.
    with urllib.request.urlopen(request, timeout=35) as response:
        return response.read().decode("utf-8", errors="replace")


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

    for day in (today, today + dt.timedelta(days=1)):
        try:
            html = fetch_html(day)
            if "gpv-periods" not in html or not re.search(r"<li[^>]*>\s*<b>1\.1</b>", html):
                raise RuntimeError("POE response does not contain the expected queue schedule")
            result = import_html(day, html)
            print(json.dumps({"date": day.isoformat(), "import": result}, ensure_ascii=False))
        except Exception as exc:
            print(f"{day.isoformat()}: {type(exc).__name__}: {exc}", file=sys.stderr)
            failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
