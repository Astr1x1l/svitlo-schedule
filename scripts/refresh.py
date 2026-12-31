import datetime as dt
import json
import os
import sys
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

POE_ENDPOINT = "https://www.poe.pl.ua/customs/newgpv-info.php"
POE_PAGE = "https://www.poe.pl.ua/disconnection/power-outages/"
API_BASE = os.environ["SVITLO_API_URL"].rstrip("/")
TOKEN = os.environ["SVITLO_IMPORT_TOKEN"]


def fetch_html(day: dt.date) -> str:
    dmy = day.strftime("%d-%m-%Y")
    form = urllib.parse.urlencode({"seldate": json.dumps({"date_in": dmy}, ensure_ascii=False)})
    req = urllib.request.Request(
        POE_ENDPOINT,
        data=form.encode("utf-8"),
        headers={
            "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            "Accept": "application/json, text/javascript, */*; q=0.01",
            "Origin": "https://www.poe.pl.ua",
            "Referer": POE_PAGE,
            "X-Requested-With": "XMLHttpRequest",
            "User-Agent": "Mozilla/5.0 (compatible; SvitloScheduleBot/1.0; +https://github.com)",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=35) as response:
        return response.read().decode("utf-8", errors="replace")


def import_html(day: dt.date, html: str) -> dict:
    body = json.dumps({"date": day.isoformat(), "html": html}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        API_BASE + "/api/import",
        data=body,
        headers={
            "Content-Type": "application/json; charset=utf-8",
            "Authorization": f"Bearer {TOKEN}",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.loads(response.read().decode("utf-8"))


def main() -> int:
    today = dt.datetime.now(ZoneInfo("Europe/Kyiv")).date()
    failed = False
    for day in (today, today + dt.timedelta(days=1)):
        try:
            html = fetch_html(day)
            result = import_html(day, html)
            print(json.dumps(result, ensure_ascii=False))
            if not result.get("ok"):
                failed = True
        except Exception as exc:
            print(f"{day.isoformat()}: {type(exc).__name__}: {exc}", file=sys.stderr)
            failed = True
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
