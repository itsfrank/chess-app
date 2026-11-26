# Production environment template for frk-server (/srv/stacks/chess/.env.tpl)
# Render via 1Password CLI on frk-server:
#   sudo /srv/bin/sync-secrets chess
# or push from your Mac via Touch ID:
#   op inject -i .env.prod.tpl | ssh frk-server 'umask 077 && cat > /srv/stacks/chess/.env'

ALLOWED_ORIGINS=https://chess.frk.gg

# Optional: uncomment any secrets you store in the `frk-server-prod` 1Password vault.
# Note: the default `openai-codex` model uses Pi OAuth login persisted in `/data/pi-agent`
# (`docker compose exec -it chess ./node_modules/.bin/pi` -> `/login`), not `OPENAI_API_KEY`.
# Uncomment API keys below if you switch to `openai/...`, `anthropic/...`, or `google/...` in Settings.
# LICHESS_TOKEN=op://frk-server-prod/chess-app/lichess-token
# OPENAI_API_KEY=op://frk-server-prod/chess-app/openai-api-key
# ANTHROPIC_API_KEY=op://frk-server-prod/chess-app/anthropic-api-key
# GEMINI_API_KEY=op://frk-server-prod/chess-app/gemini-api-key

# Optional tuning:
# CHESS_CLAIM_CHECK=1
