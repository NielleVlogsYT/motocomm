#!/bin/bash
# Auto-save session skills to Obsidian vault
# Can be called manually or added to shell profile for auto-execution

set -e

PROJECT_PATH="${1:-$HOME/Desktop/projects/motocomm}"
SESSION_LOG="$PROJECT_PATH/.session-skills.json"

# Check if there are any skills to save
if [[ ! -f "$SESSION_LOG" ]]; then
    echo "No session log found - nothing to save"
    exit 0
fi

SKILLS_COUNT=$(jq -r '.skills | length' "$SESSION_LOG" 2>/dev/null || echo "0")
if [[ "$SKILLS_COUNT" -eq 0 ]]; then
    echo "No skills tracked this session"
    exit 0
fi

echo "🔄 Auto-saving $SKILLS_COUNT session skill(s) to Obsidian..."

cd "$PROJECT_PATH"
if node session-tracker.mjs save; then
    echo "✅ Session skills saved successfully!"
else
    echo "❌ Failed to save skills" >&2
    exit 1
fi
