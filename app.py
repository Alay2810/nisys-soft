"""Deprecated Flask entrypoint.

This project now runs on a single host using Node.js + Express:
  http://127.0.0.1:4000

Run:
  cd backend
  npm install
  node server.js

Then open:
  http://127.0.0.1:4000
"""

if __name__ == "__main__":
    raise SystemExit(
        "Flask server disabled. Use the Node backend: cd backend && node server.js"
    )
