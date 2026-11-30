# Production environment template for frk-server (/srv/stacks/chess/.env.prod.tpl)
# Render via 1Password CLI on frk-server:
#   sudo /srv/bin/sync-secrets chess
#
# Note: chess-app v1 runs Stockfish in the browser (WASM) and calls Lichess & Chess.com
# directly from the browser, while frkgg manages per-account API keys. No server-side
# secrets are required in .env.

ALLOWED_ORIGINS=https://chess.frk.gg
