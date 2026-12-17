"""Who may upload, and how they pay for more.

There are no accounts. A browser carries an anonymous id ("who"). Each id gets a few free uploads; a song pack bought
through Stripe Checkout adds more. The same Stripe account as the owner's other products is used, with no SDK and no
webhook: the purchase is confirmed when the buyer comes back from Stripe. A buyer on a new device gets their songs
back with the email they paid with.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from store import DATA

FREE_UPLOADS = int(os.environ.get("SHOP_FREE_UPLOADS", "1"))
PACK_SONGS = int(os.environ.get("SHOP_PACK_SONGS", "5"))
PACK_CENTS = int(os.environ.get("SHOP_PACK_CENTS", "499"))
PRODUCT = os.environ.get("SHOP_PRODUCT", "Song pack")
APP = os.environ.get("SHOP_APP", "piano-lessons")
STRIPE_KEY = os.environ.get("STRIPE_SECRET_KEY", "").strip()
FAKE = os.environ.get("STRIPE_FAKE") == "1"
WHO_RE = re.compile(r"^[a-z0-9]{12,40}$")
SESSION_RE = re.compile(r"^cs_[A-Za-z0-9_]{10,200}$")

SHOP = DATA / "shop.json"
EVENTS = DATA / "events.jsonl"
PURCHASES = DATA / "purchases.jsonl"
REPORTS = DATA / "reports.jsonl"
STATS_KEY = DATA / "stats-key"
lock = threading.Lock()

if not STATS_KEY.exists():
    STATS_KEY.write_text(secrets.token_hex(18), encoding="utf-8")


def payments() -> str:
    return "test" if FAKE else "live" if STRIPE_KEY.startswith("sk_live") else "test" if STRIPE_KEY else "off"


def _read() -> dict:
    try:
        return json.loads(SHOP.read_text(encoding="utf-8"))
    except Exception:
        return {}


def _write(d: dict):
    tmp = SHOP.with_suffix(".tmp")
    tmp.write_text(json.dumps(d), encoding="utf-8")
    tmp.replace(SHOP)


def _account(d: dict, who: str) -> dict:
    return d.setdefault(who, {"used": 0, "bought": 0, "sessions": []})


def balance(who: str) -> dict:
    a = _read().get(who) or {"used": 0, "bought": 0}
    # One payment opens everything for good: every ready-made song and as many songs of their own as they like.
    forever = a["bought"] > 0
    left = 999 if forever else max(0, FREE_UPLOADS - a["used"])
    return {"left": left, "free": FREE_UPLOADS, "bought": a["bought"], "used": a["used"], "forever": forever,
            "pack_songs": PACK_SONGS, "pack_cents": PACK_CENTS, "payments": payments() != "off"}


def spend(who: str) -> bool:
    with lock:
        d = _read()
        a = _account(d, who)
        if a["bought"] <= 0 and FREE_UPLOADS - a["used"] <= 0:
            return False
        a["used"] += 1
        _write(d)
        return True


def refund(who: str):
    with lock:
        d = _read()
        a = _account(d, who)
        a["used"] = max(0, a["used"] - 1)
        _write(d)


def log(path, row: dict):
    row = {"at": int(time.time()), **row}
    with lock, open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row) + "\n")


def _stripe(method: str, path: str, params: dict | None = None) -> dict:
    data = urllib.parse.urlencode(params or {}).encode() if method == "POST" else None
    url = "https://api.stripe.com/v1/" + path + ("?" + urllib.parse.urlencode(params) if params and method == "GET" else "")
    req = urllib.request.Request(url, data=data, method=method, headers={"Authorization": f"Bearer {STRIPE_KEY}"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        body = json.loads(e.read() or b"{}")
        raise RuntimeError((body.get("error") or {}).get("message") or f"Stripe answered {e.code}")


def checkout(who: str, origin: str, src: str) -> str:
    """Starts a purchase of one song pack and returns the address of the payment page."""
    back = origin.rstrip("/") + "/"
    if FAKE:
        sid = "cs_test_fake" + secrets.token_hex(8)
        (DATA / "fake-sessions.json").write_text(json.dumps({**_fake(), sid: who}), encoding="utf-8")
        return f"{back}?paid={sid}"
    s = _stripe("POST", "checkout/sessions", {
        "mode": "payment",
        "success_url": back + "?paid={CHECKOUT_SESSION_ID}",
        "cancel_url": back + "?cancelled=1",
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": PACK_CENTS,
        "line_items[0][price_data][product_data][name]": f"{PRODUCT}: every song, for good",
        "metadata[app]": APP, "metadata[who]": who, "metadata[src]": src[:60],
        "payment_intent_data[statement_descriptor_suffix]": "PIANO",
        "customer_creation": "always",
    })
    return s["url"]


def _fake() -> dict:
    try:
        return json.loads((DATA / "fake-sessions.json").read_text(encoding="utf-8"))
    except Exception:
        return {}


def confirm(session_id: str, who: str) -> dict:
    """Adds the pack once the session is paid. Asking twice never adds twice."""
    if not SESSION_RE.match(session_id):
        return {"ok": False}
    if FAKE:
        paid, owner, email, amount = session_id in _fake(), _fake().get(session_id), "test@example.com", PACK_CENTS
    else:
        s = _stripe("GET", f"checkout/sessions/{session_id}")
        meta = s.get("metadata") or {}
        paid = s.get("payment_status") == "paid" and meta.get("app") == APP
        owner, amount = meta.get("who"), s.get("amount_total")
        email = ((s.get("customer_details") or {}).get("email") or "").lower()
    if not paid:
        return {"ok": False}
    who = owner if owner and WHO_RE.match(owner) else who
    with lock:
        d = _read()
        a = _account(d, who)
        new = session_id not in a["sessions"]
        if new:
            a["sessions"].append(session_id)
            a["bought"] += PACK_SONGS
            a["email"] = hashlib.sha256(email.encode()).hexdigest() if email else a.get("email")
            _write(d)
    if new:
        log(PURCHASES, {"who": who, "session": session_id, "cents": amount, "email": hashlib.sha256(email.encode()).hexdigest()})
        log(EVENTS, {"who": who, "e": "paid"})
    return {"ok": True, "new": new}


def restore(email: str, who: str) -> bool:
    """Moves what was bought with this email onto this browser."""
    h = hashlib.sha256(email.strip().lower().encode()).hexdigest()
    with lock:
        d = _read()
        moved = False
        me = _account(d, who)
        for other, a in list(d.items()):
            if other == who or not hmac.compare_digest(a.get("email") or "", h):
                continue
            me["bought"] += a["bought"]; me["used"] += max(0, a["used"] - FREE_UPLOADS)
            me["sessions"] += a["sessions"]; me["email"] = h
            a.update(bought=0, sessions=[])
            moved = True
        if moved:
            _write(d)
    return moved or (d.get(who, {}).get("email") == h and d[who]["bought"] > 0)


def stats() -> dict:
    """What people did, counted as different people per step, and split by where they came from, where they are,
    what they use and which page they were on. Rows written before robots were filtered out carry no place and are left out."""
    counts: dict[str, set] = {}
    why: dict[str, int] = {}
    kinds: dict[str, int] = {}
    seen: dict[str, dict] = {}   # per person: when they were here, where they came from, what they did
    problems: list = []
    splits: dict[str, dict[str, set]] = {"src": {}, "tz": {}, "dev": {}, "path": {}}
    by_src: dict[str, dict[str, set]] = {}
    try:
        for line in open(EVENTS, encoding="utf-8"):
            r = json.loads(line)
            if "tz" not in r and r["e"] not in ("paid", "upload", "checkout_start"):
                continue
            who = r.get("who")
            p = seen.setdefault(who, {"at": [], "src": r.get("src") or "direct", "did": set(), "tz": r.get("tz")})
            p["at"].append(r.get("at") or 0)
            p["did"].add(r["e"])
            counts.setdefault(r["e"], set()).add(who)
            if r["e"] == "upload_start":
                ext = (r.get("detail") or "?").split(" ")[0]
                kinds[ext] = kinds.get(ext, 0) + 1
            if r["e"] in ("upload_error", "record_error"):
                problems.append({"at": r.get("at"), "dev": r.get("dev"), "what": ("recording: " if r["e"] == "record_error" else "") + (r.get("detail") or "")})
            if r["e"] == "survey":
                why[r.get("detail") or "?"] = why.get(r.get("detail") or "?", 0) + 1
            by_src.setdefault(r.get("src") or "direct", {}).setdefault(r["e"], set()).add(who)
            for field in ("tz", "dev", "path"):
                if r.get(field):
                    splits[field].setdefault(r[field], set()).add(who)
    except FileNotFoundError:
        pass
    cents, n = 0, 0
    try:
        for line in open(PURCHASES, encoding="utf-8"):
            cents += json.loads(line).get("cents") or 0; n += 1
    except FileNotFoundError:
        pass
    reports = []
    try:
        reports = [json.loads(line) for line in open(REPORTS, encoding="utf-8")][-100:]
    except FileNotFoundError:
        pass
    # Someone came back if they were here again more than an hour after their first visit, or on another day.
    back = {"people": 0, "another_day": 0, "from_the_ad": 0, "played_a_lesson": 0, "who": []}
    for who, p in seen.items():
        at = sorted(t for t in p["at"] if t)
        if len(at) < 2 or at[-1] - at[0] < 3600:
            continue
        days = {time.strftime("%Y-%m-%d", time.gmtime(t)) for t in at}
        back["people"] += 1
        back["another_day"] += len(days) > 1
        back["from_the_ad"] += str(p["src"]).startswith("fb-")
        back["played_a_lesson"] += "practice_start" in p["did"]
        back["who"].append({"source": p["src"], "time_zone": p["tz"], "days": len(days), "visits_apart_hours": round((at[-1] - at[0]) / 3600, 1),
                            "did": sorted(p["did"])})
    top = lambda d: dict(sorted(((k, len(v)) for k, v in d.items()), key=lambda kv: -kv[1])[:15])
    return {"people": {k: len(v) for k, v in counts.items()},
            "by_source": {s: {k: len(v) for k, v in e.items()} for s, e in by_src.items()},
            "by_time_zone": top(splits["tz"]), "by_device": top(splits["dev"]), "by_page": top(splits["path"]),
            "came_back": back, "what_stopped_people": why, "upload_file_types": kinds, "upload_problems": problems[-50:], "reports": [{"at": r.get("at"), "text": r.get("text"), "path": r.get("path"), "dev": r.get("dev")} for r in reports],
            "purchases": n, "revenue_cents": cents, "payments": payments()}
