# Auctionly – Online Auction Platform

A mini auction platform where users can list items, place bids and complete a simulated checkout.

## Tech stack
- **Frontend:** HTML, CSS, JavaScript (no frameworks)
- **Backend:** Python (standard library only)
- **Database:** SQLite

## Features
- Sign up, log in and edit your profile
- Search auctions and filter by category or status
- Create auctions with image upload
- Live bidding, with notifications
- Pages for your auctions, bids and won items
- Demo checkout (Card, UPI, Net Banking, Wallet, PayPal). No money is charged.
- Admin panel to manage users, auctions, bids and payments

## Auction rules
- A bid must be at least the starting price, or the current bid plus the increment
- Sellers cannot bid on their own items
- A bid in the last minute extends the auction by 1 minute
- Only the winner can pay, and the seller can mark the item shipped after payment

## Run locally
You need Python 3.8 or later. No `pip install` is required.

```bash
python server.py
```

Open http://localhost:8000

To reset the database to demo data:

```bash
python server.py --reset
```

## Demo accounts
| Role | Email | Password |
|---|---|---|
| User | john@demo.com | user123 |
| User | alice@demo.com | user123 |
| User | bob@demo.com | user123 |
| Admin | admin@auctionly.com | admin123 |

## Project structure
```
server.py           Backend: REST API, database, sessions, auction logic
static/index.html   Page shell
static/style.css    Styles
static/app.js       Pages, routing and API calls
auction.db          Created automatically on first run
```

## Security
Passwords are salted and hashed (PBKDF2), and sessions use HttpOnly cookies. Change the demo passwords before putting the app online.
