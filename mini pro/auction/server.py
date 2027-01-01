import hashlib
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

BASE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(BASE, "static")
DB_PATH = os.path.join(BASE, "auction.db")
PORT = int(os.environ.get("PORT", 8000))
LOCK = threading.RLock()
SHIPPING = 15.0
MAX_BODY = 8 * 1024 * 1024
HOUR = 3600 * 1000


def now():
    return int(time.time() * 1000)


class ApiError(Exception):
    def __init__(self, message, code=400):
        super().__init__(message)
        self.message, self.code = message, code



SCHEMA = """
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL, pw_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user',
  phone TEXT DEFAULT '', address TEXT DEFAULT '', since INTEGER NOT NULL, blocked INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auctions(
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '',
  image TEXT DEFAULT '', start_price REAL NOT NULL, increment REAL NOT NULL, starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL, seller_id INTEGER NOT NULL, removed INTEGER DEFAULT 0, settled INTEGER DEFAULT 0,
  pay_status TEXT, pay_amount REAL, pay_shipping REAL, pay_method TEXT, paid_at INTEGER, ship_address TEXT);
CREATE TABLE IF NOT EXISTS bids(
  id INTEGER PRIMARY KEY AUTOINCREMENT, auction_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  amount REAL NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, text TEXT NOT NULL,
  type TEXT DEFAULT 'info', link TEXT DEFAULT '', at INTEGER NOT NULL, read INTEGER DEFAULT 0);
"""

conn = sqlite3.connect(DB_PATH, check_same_thread=False)
conn.row_factory = sqlite3.Row


def hash_pw(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 120_000).hex()


def add_user(name, email, password, role="user", phone="", address="", since=None):
    salt = secrets.token_hex(16)
    cur = conn.execute(
        "INSERT INTO users(name,email,salt,pw_hash,role,phone,address,since) VALUES(?,?,?,?,?,?,?,?)",
        (name, email.lower(), salt, hash_pw(password, salt), role, phone, address, since or now()))
    return cur.lastrowid


def seed():
    t = now()
    img = lambda i: f"https://images.unsplash.com/{i}?w=800&auto=format&fit=crop"
    admin = add_user("Operator", "admin@auctionly.com", "admin123", "admin", since=t - 400 * 24 * HOUR)
    john = add_user("John Doe", "john@demo.com", "user123", phone="+1 987 654 3210",
                    address="123 Auction Street, Bidding City, AC 12345", since=t - 300 * 24 * HOUR)
    alice = add_user("Alice Smith", "alice@demo.com", "user123", since=t - 200 * 24 * HOUR)
    bob = add_user("Bob Johnson", "bob@demo.com", "user123", since=t - 100 * 24 * HOUR)
    items = [
        ("Rolex Submariner Date", "Watches", img("photo-1524805444758-089113d48a6d"), 3800, 50, 2.7, alice,
         [(bob, 4200, 5), (alice, 4150, 30)],
         "A timeless classic, the Rolex Submariner Date features a 41mm stainless steel case, black dial, and exceptional water resistance."),
        ("MacBook Pro M2", "Electronics", img("photo-1517336714739-489689fd1ca8"), 700, 20, 0.75, bob,
         [(alice, 850, 5), (bob, 830, 15)],
         "13-inch MacBook Pro with M2 chip, 16GB RAM, 512GB SSD. Excellent condition, includes charger."),
        ("Canon EOS 80D", "Electronics", img("photo-1516035069371-29a1b244cc32"), 500, 10, 5, alice,
         [(bob, 620, 60)], "24.2MP DSLR camera body with 18-135mm lens. Low shutter count."),
        ("Nike Air Jordan 1", "Fashion", img("photo-1552346154-21d32810aba3"), 300, 10, 8, bob,
         [(alice, 450, 120)], "Air Jordan 1 Retro High, size 10, deadstock with original box."),
        ("Vintage Camera", "Collectibles", img("photo-1495121553079-4c61bcce1894"), 100, 10, 30, alice,
         [], "Fully working 1960s film camera with leather case."),
    ]
    for title, cat, image, start, inc, hours, seller, bids, desc in items:
        cur = conn.execute(
            "INSERT INTO auctions(title,category,description,image,start_price,increment,starts_at,ends_at,seller_id)"
            " VALUES(?,?,?,?,?,?,?,?,?)",
            (title, cat, desc, image, start, inc, t - 24 * HOUR, t + int(hours * HOUR), seller))
        for uid, amount, mins in bids:
            conn.execute("INSERT INTO bids(auction_id,user_id,amount,at) VALUES(?,?,?,?)",
                         (cur.lastrowid, uid, amount, t - mins * 60000))
    conn.commit()


def init_db(reset=False):
    with LOCK:
        if reset:
            for tbl in ("notifications", "bids", "auctions", "sessions", "users"):
                conn.execute(f"DROP TABLE IF EXISTS {tbl}")
        conn.executescript(SCHEMA)
        try:  # upgrade databases created before delivery addresses existed
            conn.execute("ALTER TABLE auctions ADD COLUMN ship_address TEXT")
        except sqlite3.OperationalError:
            pass
        if conn.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            seed()



def notify(uid, text, typ="info", link=""):
    conn.execute("INSERT INTO notifications(user_id,text,type,link,at) VALUES(?,?,?,?,?)", (uid, text, typ, link, now()))


def money(n):
    return "${:,.2f}".format(n).replace(".00", "")


def status_of(a):
    if a["removed"]:
        return "removed"
    t = now()
    if t < a["starts_at"]:
        return "upcoming"
    if t >= a["ends_at"]:
        return "ended"
    return "live"


def top_bid(aid):
    return conn.execute(
        "SELECT b.*, u.name FROM bids b JOIN users u ON u.id=b.user_id WHERE auction_id=? "
        "ORDER BY amount DESC, at ASC LIMIT 1", (aid,)).fetchone()


def settle_ended():
    
    with LOCK:
        rows = conn.execute("SELECT * FROM auctions WHERE settled=0 AND removed=0 AND ends_at<=?", (now(),)).fetchall()
        for a in rows:
            w = top_bid(a["id"])
            if w:
                conn.execute("UPDATE auctions SET settled=1, pay_status='pending', pay_amount=?, pay_shipping=? WHERE id=?",
                             (w["amount"], SHIPPING, a["id"]))
                notify(w["user_id"], f"You won the auction for {a['title']}. Complete your payment.", "win", f"#/checkout/{a['id']}")
                notify(a["seller_id"], f"Your auction {a['title']} ended. Winning bid: {money(w['amount'])}.", "info", f"#/auction/{a['id']}")
            else:
                conn.execute("UPDATE auctions SET settled=1 WHERE id=?", (a["id"],))
                notify(a["seller_id"], f"Your auction {a['title']} ended without bids.", "info", f"#/auction/{a['id']}")
        if rows:
            conn.commit()


def auction_dict(a, viewer=None, detail=False):
    st = status_of(a)
    top = top_bid(a["id"])
    count = conn.execute("SELECT COUNT(*) FROM bids WHERE auction_id=?", (a["id"],)).fetchone()[0]
    seller = conn.execute("SELECT name, since FROM users WHERE id=?", (a["seller_id"],)).fetchone()
    cur_price = top["amount"] if top else a["start_price"]
    d = {
        "id": a["id"], "title": a["title"], "category": a["category"], "description": a["description"],
        "image": a["image"], "start_price": a["start_price"], "increment": a["increment"],
        "starts_at": a["starts_at"], "ends_at": a["ends_at"], "status": st,
        "seller_id": a["seller_id"], "seller_name": seller["name"], "seller_since": seller["since"],
        "bid_count": count, "current_price": cur_price,
        "min_next": (top["amount"] + a["increment"]) if top else a["start_price"],
        "top_bidder_id": top["user_id"] if top else None, "top_bidder_name": top["name"] if top else None,
        "payment": None,
    }
    if a["pay_status"] and viewer and (viewer["role"] == "admin" or viewer["id"] in (a["seller_id"], d["top_bidder_id"])):
        d["payment"] = {"status": a["pay_status"], "amount": a["pay_amount"], "shipping": a["pay_shipping"], "method": a["pay_method"],
                        "address": json.loads(a["ship_address"]) if a["ship_address"] else None}
    if viewer:
        d["is_seller"] = viewer["id"] == a["seller_id"]
        d["is_winner"] = st == "ended" and d["top_bidder_id"] == viewer["id"]
    if detail:
        d["bids"] = [dict(r) for r in conn.execute(
            "SELECT b.amount, b.at, b.user_id, u.name FROM bids b JOIN users u ON u.id=b.user_id "
            "WHERE auction_id=? ORDER BY at DESC, amount DESC", (a["id"],))]
    return d


def get_auction(aid):
    a = conn.execute("SELECT * FROM auctions WHERE id=?", (aid,)).fetchone()
    if not a:
        raise ApiError("Auction not found.", 404)
    return a


def user_public(u):
    return {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"], "phone": u["phone"],
            "address": u["address"], "since": u["since"], "blocked": bool(u["blocked"])}



ROUTES = []


def route(method, pattern, auth=None):
    
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), auth, fn))
        return fn
    return deco


class Ctx:
    def __init__(self, user, body, query, token):
        self.user, self.body, self.query, self.token = user, body, query, token
        self.set_cookie = None


def need(body, key, label=None):
    v = body.get(key)
    if v is None or (isinstance(v, str) and not v.strip()):
        raise ApiError(f"{label or key} is required.")
    return v.strip() if isinstance(v, str) else v


def start_session(ctx, uid):
    token = secrets.token_urlsafe(32)
    conn.execute("INSERT INTO sessions(token,user_id,created) VALUES(?,?,?)", (token, uid, now()))
    conn.commit()
    ctx.set_cookie = f"sid={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000"


@route("POST", "/api/signup")
def signup(ctx, m):
    name, email, pw = need(ctx.body, "name", "Name"), need(ctx.body, "email", "Email"), ctx.body.get("password", "")
    if not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
        raise ApiError("Enter a valid email address.")
    if len(pw) < 6:
        raise ApiError("Password needs at least 6 characters.")
    if conn.execute("SELECT 1 FROM users WHERE email=?", (email.lower(),)).fetchone():
        raise ApiError("An account with this email already exists.", 409)
    uid = add_user(name, email, pw)
    notify(uid, "Welcome to Auctionly! Start browsing live auctions.", "info", "#/browse")
    start_session(ctx, uid)
    u = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    return {"user": user_public(u)}


@route("POST", "/api/login")
def login(ctx, m):
    email, pw = need(ctx.body, "email", "Email"), ctx.body.get("password", "")
    u = conn.execute("SELECT * FROM users WHERE email=?", (email.lower(),)).fetchone()
    if not u or not secrets.compare_digest(hash_pw(pw, u["salt"]), u["pw_hash"]):
        raise ApiError("Invalid email or password.", 401)
    if u["blocked"]:
        raise ApiError("This account has been blocked by an operator.", 403)
    start_session(ctx, u["id"])
    return {"user": user_public(u)}


@route("POST", "/api/logout")
def logout(ctx, m):
    if ctx.token:
        conn.execute("DELETE FROM sessions WHERE token=?", (ctx.token,))
        conn.commit()
    ctx.set_cookie = "sid=; Path=/; Max-Age=0"
    return {"ok": True}


@route("GET", "/api/me")
def me(ctx, m):
    if not ctx.user:
        return {"user": None, "server_now": now()}
    unread = conn.execute("SELECT COUNT(*) FROM notifications WHERE user_id=? AND read=0", (ctx.user["id"],)).fetchone()[0]
    return {"user": user_public(ctx.user), "unread": unread, "server_now": now()}


@route("PUT", "/api/profile", "user")
def update_profile(ctx, m):
    name = need(ctx.body, "name", "Name")
    conn.execute("UPDATE users SET name=?, phone=?, address=? WHERE id=?",
                 (name, str(ctx.body.get("phone", ""))[:40], str(ctx.body.get("address", ""))[:200], ctx.user["id"]))
    conn.commit()
    return {"user": user_public(conn.execute("SELECT * FROM users WHERE id=?", (ctx.user["id"],)).fetchone())}


@route("GET", "/api/auctions")
def list_auctions(ctx, m):
    cat = ctx.query.get("cat", [""])[0]
    q = ctx.query.get("q", [""])[0].lower()
    st = ctx.query.get("status", ["all"])[0]
    out = []
    for a in conn.execute("SELECT * FROM auctions WHERE removed=0 ORDER BY id DESC"):
        d = auction_dict(a, ctx.user)
        if cat and d["category"] != cat:
            continue
        if q and q not in d["title"].lower():
            continue
        if st != "all" and d["status"] != st:
            continue
        out.append(d)
    return {"auctions": out, "server_now": now()}


@route("GET", r"/api/auctions/(\d+)")
def one_auction(ctx, m):
    a = get_auction(int(m.group(1)))
    if a["removed"] and not (ctx.user and ctx.user["role"] == "admin"):
        raise ApiError("This auction was removed by an operator.", 404)
    return {"auction": auction_dict(a, ctx.user, detail=True), "server_now": now()}


@route("POST", "/api/auctions", "user")
def create_auction(ctx, m):
    b = ctx.body
    title, category = need(b, "title", "Title"), need(b, "category", "Category")
    try:
        start_price, inc = float(b.get("start_price")), float(b.get("increment"))
    except (TypeError, ValueError):
        raise ApiError("Starting price and increment must be numbers.")
    if start_price <= 0 or inc <= 0:
        raise ApiError("Starting price and increment must be greater than 0.")
    try:
        ends = int(b.get("ends_at"))
        starts = int(b.get("starts_at") or now())
    except (TypeError, ValueError):
        raise ApiError("Enter valid start and end dates.")
    if ends <= max(starts, now()):
        raise ApiError("End date must be in the future and after the start date.")
    image = str(b.get("image") or "")
    if image and not (image.startswith("data:image/") or image.startswith("http")):
        raise ApiError("Invalid image.")
    if not image:
        image = "https://images.unsplash.com/photo-1472851294608-062f824d29cc?w=800&auto=format&fit=crop"
    cur = conn.execute(
        "INSERT INTO auctions(title,category,description,image,start_price,increment,starts_at,ends_at,seller_id)"
        " VALUES(?,?,?,?,?,?,?,?,?)",
        (title[:120], category, str(b.get("description", ""))[:3000], image, start_price, inc, starts, ends, ctx.user["id"]))
    notify(ctx.user["id"], f"Your auction {title} was created.", "info", f"#/auction/{cur.lastrowid}")
    conn.commit()
    return {"id": cur.lastrowid}


@route("POST", r"/api/auctions/(\d+)/bid", "user")
def place_bid(ctx, m):
    a = get_auction(int(m.group(1)))
    st = status_of(a)
    if st != "live":
        raise ApiError("This auction is not live.")
    if a["seller_id"] == ctx.user["id"]:
        raise ApiError("You cannot bid on your own auction.")
    try:
        amount = round(float(ctx.body.get("amount")), 2)
    except (TypeError, ValueError):
        raise ApiError("Enter a valid bid amount.")
    top = top_bid(a["id"])
    min_next = (top["amount"] + a["increment"]) if top else a["start_price"]
    if amount < min_next:
        raise ApiError(f"Minimum bid is {money(min_next)}.")
    conn.execute("INSERT INTO bids(auction_id,user_id,amount,at) VALUES(?,?,?,?)", (a["id"], ctx.user["id"], amount, now()))
    link = f"#/auction/{a['id']}"
    if top and top["user_id"] != ctx.user["id"]:
        notify(top["user_id"], f"You've been outbid on {a['title']}. New bid: {money(amount)}.", "outbid", link)
    notify(ctx.user["id"], f"Your bid of {money(amount)} is now the highest for {a['title']}.", "bid", link)
    notify(a["seller_id"], f"New bid of {money(amount)} on {a['title']}.", "info", link)
    if a["ends_at"] - now() < 60000:  
        conn.execute("UPDATE auctions SET ends_at=ends_at+60000 WHERE id=?", (a["id"],))
    conn.commit()
    return {"auction": auction_dict(get_auction(a["id"]), ctx.user, detail=True)}


@route("POST", r"/api/auctions/(\d+)/pay", "user")
def pay(ctx, m):
    a = get_auction(int(m.group(1)))
    w = top_bid(a["id"])
    if status_of(a) != "ended" or not w or w["user_id"] != ctx.user["id"]:
        raise ApiError("You are not the winner of this auction.", 403)
    if a["pay_status"] != "pending":
        raise ApiError("This auction is already paid.")
    method = ctx.body.get("method", "card")
    if method not in ("card", "upi", "netbanking", "wallet", "paypal"):
        raise ApiError("Choose a payment method.")
    addr = ctx.body.get("address") or {}
    clean = {k: str(addr.get(k, "")).strip()[:200] for k in ("name", "phone", "line", "city", "state", "pin")}
    if not all(clean.values()):
        raise ApiError("Please fill in your full delivery address.")
    conn.execute("UPDATE auctions SET pay_status='paid', pay_method=?, paid_at=?, ship_address=? WHERE id=?", (method, now(), json.dumps(clean), a["id"]))
    full = f"{clean['line']}, {clean['city']}, {clean['state']} {clean['pin']}"
    conn.execute("UPDATE users SET address=?, phone=CASE WHEN phone='' THEN ? ELSE phone END WHERE id=?", (full, clean["phone"], ctx.user["id"]))
    notify(ctx.user["id"], f"Your payment for {a['title']} is confirmed.", "pay", "#/won")
    notify(a["seller_id"], f"Buyer paid for {a['title']}. Please ship the item.", "info", "#/my-auctions")
    conn.commit()
    return {"ok": True}


@route("POST", r"/api/auctions/(\d+)/ship", "user")
def ship(ctx, m):
    a = get_auction(int(m.group(1)))
    if a["seller_id"] != ctx.user["id"] and ctx.user["role"] != "admin":
        raise ApiError("Only the seller can ship this item.", 403)
    if a["pay_status"] != "paid":
        raise ApiError("The buyer hasn't paid yet.")
    conn.execute("UPDATE auctions SET pay_status='shipped' WHERE id=?", (a["id"],))
    w = top_bid(a["id"])
    notify(w["user_id"], f"{a['title']} has been shipped.", "info", "#/won")
    conn.commit()
    return {"ok": True}


@route("GET", "/api/my/auctions", "user")
def my_auctions(ctx, m):
    rows = conn.execute("SELECT * FROM auctions WHERE seller_id=? ORDER BY id DESC", (ctx.user["id"],))
    return {"auctions": [auction_dict(a, ctx.user) for a in rows], "server_now": now()}


@route("GET", "/api/my/bids", "user")
def my_bids(ctx, m):
    rows = conn.execute("SELECT * FROM auctions WHERE removed=0 AND id IN (SELECT auction_id FROM bids WHERE user_id=?) ORDER BY ends_at",
                        (ctx.user["id"],)).fetchall()
    out = []
    for a in rows:
        d = auction_dict(a, ctx.user)
        d["my_best"] = conn.execute("SELECT MAX(amount) FROM bids WHERE auction_id=? AND user_id=?", (a["id"], ctx.user["id"])).fetchone()[0]
        d["leading"] = d["top_bidder_id"] == ctx.user["id"]
        out.append(d)
    return {"auctions": out, "server_now": now()}


@route("GET", "/api/my/won", "user")
def my_won(ctx, m):
    rows = [auction_dict(a, ctx.user) for a in conn.execute("SELECT * FROM auctions WHERE removed=0 AND ends_at<=? ORDER BY ends_at DESC", (now(),))]
    return {"auctions": [d for d in rows if d["top_bidder_id"] == ctx.user["id"]]}


@route("GET", "/api/my/stats", "user")
def my_stats(ctx, m):
    uid, t = ctx.user["id"], now()
    won = conn.execute("SELECT COUNT(*) FROM auctions a WHERE removed=0 AND ends_at<=? AND (SELECT user_id FROM bids WHERE auction_id=a.id ORDER BY amount DESC, at ASC LIMIT 1)=?", (t, uid)).fetchone()[0]
    active = conn.execute("SELECT COUNT(DISTINCT a.id) FROM auctions a JOIN bids b ON b.auction_id=a.id WHERE b.user_id=? AND a.removed=0 AND a.starts_at<=? AND a.ends_at>?", (uid, t, t)).fetchone()[0]
    selling = conn.execute("SELECT COUNT(*) FROM auctions WHERE seller_id=? AND removed=0 AND ends_at>?", (uid, t)).fetchone()[0]
    spent = conn.execute("SELECT COALESCE(SUM(a.pay_amount + a.pay_shipping),0) FROM auctions a WHERE a.pay_status IN ('paid','shipped') AND (SELECT user_id FROM bids WHERE auction_id=a.id ORDER BY amount DESC, at ASC LIMIT 1)=?", (uid,)).fetchone()[0]
    return {"won": won, "active": active, "selling": selling, "spent": spent}


@route("GET", "/api/notifications", "user")
def notifications(ctx, m):
    rows = conn.execute("SELECT * FROM notifications WHERE user_id=? ORDER BY at DESC, id DESC LIMIT 100", (ctx.user["id"],))
    return {"notifications": [dict(r) for r in rows]}


@route("POST", "/api/notifications/read", "user")
def read_notifications(ctx, m):
    nid = ctx.body.get("id")
    if nid:
        conn.execute("UPDATE notifications SET read=1 WHERE id=? AND user_id=?", (nid, ctx.user["id"]))
    else:
        conn.execute("UPDATE notifications SET read=1 WHERE user_id=?", (ctx.user["id"],))
    conn.commit()
    return {"ok": True}


# ---- operator (admin) API
@route("GET", "/api/admin/stats", "admin")
def admin_stats(ctx, m):
    q = lambda sql, *a: conn.execute(sql, a).fetchone()[0]
    t = now()
    return {
        "users": q("SELECT COUNT(*) FROM users WHERE role='user'"),
        "active_auctions": q("SELECT COUNT(*) FROM auctions WHERE removed=0 AND starts_at<=? AND ends_at>?", t, t),
        "bids": q("SELECT COUNT(*) FROM bids"),
        "transactions": q("SELECT COALESCE(SUM(pay_amount),0) FROM auctions WHERE pay_status IN ('paid','shipped')"),
        "recent": [auction_dict(a, ctx.user) for a in conn.execute("SELECT * FROM auctions ORDER BY id DESC LIMIT 6")],
    }


@route("GET", "/api/admin/users", "admin")
def admin_users(ctx, m):
    return {"users": [user_public(u) for u in conn.execute("SELECT * FROM users ORDER BY id")]}


@route("POST", r"/api/admin/users/(\d+)/block", "admin")
def admin_block(ctx, m):
    uid = int(m.group(1))
    u = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not u:
        raise ApiError("User not found.", 404)
    if u["role"] == "admin":
        raise ApiError("Operators can't be blocked.")
    blocked = 0 if u["blocked"] else 1
    conn.execute("UPDATE users SET blocked=? WHERE id=?", (blocked, uid))
    if blocked:
        conn.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
    conn.commit()
    return {"blocked": bool(blocked)}


@route("GET", "/api/admin/auctions", "admin")
def admin_auctions(ctx, m):
    return {"auctions": [auction_dict(a, ctx.user) for a in conn.execute("SELECT * FROM auctions ORDER BY id DESC")]}


@route("POST", r"/api/admin/auctions/(\d+)/end", "admin")
def admin_end(ctx, m):
    a = get_auction(int(m.group(1)))
    if status_of(a) != "live":
        raise ApiError("Only live auctions can be ended.")
    conn.execute("UPDATE auctions SET ends_at=? WHERE id=?", (now() - 1, a["id"]))
    conn.commit()
    settle_ended()
    return {"ok": True}


@route("POST", r"/api/admin/auctions/(\d+)/remove", "admin")
def admin_remove(ctx, m):
    a = get_auction(int(m.group(1)))
    if a["removed"]:
        raise ApiError("Already removed.")
    conn.execute("UPDATE auctions SET removed=1 WHERE id=?", (a["id"],))
    notify(a["seller_id"], f"Your auction {a['title']} was removed by an operator.", "info")
    for r in conn.execute("SELECT DISTINCT user_id FROM bids WHERE auction_id=? AND user_id!=?", (a["id"], a["seller_id"])):
        notify(r["user_id"], f"The auction {a['title']} was cancelled.", "info")
    conn.commit()
    return {"ok": True}


@route("GET", "/api/admin/bids", "admin")
def admin_bids(ctx, m):
    rows = conn.execute("SELECT b.amount, b.at, u.name AS bidder, a.title, a.id AS auction_id FROM bids b "
                        "JOIN users u ON u.id=b.user_id JOIN auctions a ON a.id=b.auction_id ORDER BY b.at DESC LIMIT 300")
    return {"bids": [dict(r) for r in rows]}


@route("GET", "/api/admin/payments", "admin")
def admin_payments(ctx, m):
    out = []
    for a in conn.execute("SELECT * FROM auctions WHERE pay_status IS NOT NULL ORDER BY id DESC"):
        d = auction_dict(a, ctx.user)
        out.append({"title": a["title"], "auction_id": a["id"], "buyer": d["top_bidder_name"], "seller": d["seller_name"],
                    "amount": a["pay_amount"] + a["pay_shipping"], "status": a["pay_status"], "method": a["pay_method"]})
    return {"payments": out}


@route("POST", "/api/admin/reset", "admin")
def admin_reset(ctx, m):
    init_db(reset=True)
    ctx.set_cookie = "sid=; Path=/; Max-Age=0"
    return {"ok": True}



class Handler(BaseHTTPRequestHandler):
    server_version = "Auctionly/1.0"

    def log_message(self, fmt, *args):
        if os.environ.get("VERBOSE"):
            super().log_message(fmt, *args)

    def _token(self):
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == "sid":
                return v
        return None

    def _send_json(self, code, data, cookie=None):
        payload = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(payload)

    def _api(self, method, parsed):
        try:
            body = {}
            if method in ("POST", "PUT"):
                length = int(self.headers.get("Content-Length") or 0)
                if length > MAX_BODY:
                    raise ApiError("Request too large.", 413)
                if length:
                    try:
                        body = json.loads(self.rfile.read(length) or b"{}")
                    except ValueError:
                        raise ApiError("Invalid JSON.")
                    if not isinstance(body, dict):
                        raise ApiError("Invalid JSON.")
            with LOCK:
                settle_ended()
                token = self._token()
                user = None
                if token:
                    user = conn.execute("SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?", (token,)).fetchone()
                    if user and user["blocked"]:
                        user = None
                ctx = Ctx(user, body, parse_qs(parsed.query), token)
                for r_method, pattern, auth, fn in ROUTES:
                    m = pattern.match(parsed.path)
                    if m and r_method == method:
                        if auth and not user:
                            raise ApiError("Please log in first.", 401)
                        if auth == "admin" and user["role"] != "admin":
                            raise ApiError("Operator access only.", 403)
                        result = fn(ctx, m)
                        return self._send_json(200, result, ctx.set_cookie)
            raise ApiError("Not found.", 404)
        except ApiError as e:
            with LOCK:
                conn.rollback()
            self._send_json(e.code, {"error": e.message})
        except Exception as e:  # pragma: no cover
            with LOCK:
                conn.rollback()
            print("Server error:", repr(e), file=sys.stderr)
            self._send_json(500, {"error": "Internal server error."})

    def _static(self, path):
        if path in ("", "/"):
            path = "/index.html"
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC) or not os.path.isfile(full):
            full = os.path.join(STATIC, "index.html")
            if path.startswith("/api") or "." in os.path.basename(path):
                self.send_error(404)
                return
        with open(full, "rb") as f:
            data = f.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") or ctype.endswith("javascript") else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = urlparse(self.path)
        self._api("GET", p) if p.path.startswith("/api/") else self._static(p.path)

    def do_POST(self):
        p = urlparse(self.path)
        self._api("POST", p) if p.path.startswith("/api/") else self.send_error(404)

    def do_PUT(self):
        p = urlparse(self.path)
        self._api("PUT", p) if p.path.startswith("/api/") else self.send_error(404)


def background_settler():
    while True:
        time.sleep(5)
        try:
            settle_ended()
        except Exception as e:  # pragma: no cover
            print("settle error", e, file=sys.stderr)


if __name__ == "__main__":
    init_db(reset="--reset" in sys.argv)
    threading.Thread(target=background_settler, daemon=True).start()
    srv = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Auctionly running at http://localhost:{PORT}  (Ctrl+C to stop)")
    print("  User:     john@demo.com / user123")
    print("  Operator: admin@auctionly.com / admin123")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
