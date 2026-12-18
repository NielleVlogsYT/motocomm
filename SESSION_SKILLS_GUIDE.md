# Session Skills - Auto-Save to Obsidian

## Quick Start

### Option 1: Simple One-Liner (End of Session)
```bash
node save-session-skills.mjs "skill-name" "What was learned" 
```

### Option 2: Track During Session, Save at End
```bash
# During session - track learnings as they happen
node session-tracker.mjs add "webrtc-screen-off" "Handling screen-off WebRTC on Android with MediaSession" "webrtc" "Full implementation details..."

# At end of session - save all to Obsidian
node session-tracker.mjs save
```

### Option 3: Use as Module in Code
```javascript
import { trackSkill, saveSessionSkills, listTrackedSkills } from './session-tracker.mjs';

// During work
trackSkill("opus-sdp-tuning", "Tuning Opus SDP for music vs voice streams", "audio", "Code snippet...");

// At end
saveSessionSkills();
```

---

## What Gets Saved

Each skill creates a markdown file in `Skills/` folder:
- **Frontmatter**: name, description, tags, date
- **Content**: Full details, code snippets, patterns learned
- **Index.md**: Auto-updated with new skill entry
- **Recent Changes**: Timestamped log entry

---

## Example Skills to Track

| Category | Examples |
|----------|----------|
| `webrtc` | Screen-off handling, mesh topology, ICE candidate tricks |
| `audio` | Opus tuning, Web Audio API patterns, MediaStream mixing |
| `pwa` | Service worker caching, manifest, offline-first patterns |
| `android` | Termux wake locks, Chrome background tabs, WebView kiosk |
| `testing` | Smoke test patterns, socket.io test harness |
| `architecture` | Room signaling design, host promotion logic |

---

## Integration with AGENTS.md

Add this to your AGENTS.md:

```markdown
# Session Skills Auto-Save
- **At the end of every session:** Run `node session-tracker.mjs save` to persist all tracked skills to Obsidian
- **During sessions:** Use `node session-tracker.mjs add "name" "desc" "category"` to track learnings in real-time
- **Skills saved to:** `Skills/<skill-name>.md` in Obsidian vault with auto-updated Index.md
```

---

## Vault Path Configuration

Set your Obsidian vault path:
```bash
# Windows (PowerShell)
$env:OBSIDIAN_VAULT_PATH = "C:\Users\Doba\ObsidianVault"

# Or edit the constant in session-tracker.mjs / save-session-skills.mjs
```

---

## Example Session Flow

```bash
# 1. Start session - check what's already tracked
node session-tracker.mjs summary

# 2. Work on project... learn something new
node session-tracker.mjs add "screen-off-media-session" "Using MediaSession API to keep WebRTC alive with screen off on Android" "webrtc" "mediaSession.setActionHandler('pause', ...); navigator.mediaSession.metadata = ..."

# 3. Learn another thing
node session-tracker.mjs add "opus-sdp-munging" "Per-stream Opus parameter tuning via SDP munging (stereo=1 for music, usedtx=1 for voice)" "audio" "tuneOpusSdp() function matches msid to apply different params"

# 4. End of session - save all
node session-tracker.mjs save

# Output:
# ✅ Created: screen-off-media-session.md
# ✅ Created: opus-sdp-munging.md
# ✅ Updated Skills/Index.md
# 🎉 All session skills saved to Obsidian vault!
#    Total skills saved: 2
```

---

## Verification

After saving, check your Obsidian vault:
- `Skills/screen-off-media-session.md` - New skill note
- `Skills/opus-sdp-munging.md` - New skill note  
- `Skills/Index.md` - Updated with new entries in table + Recent Changes
