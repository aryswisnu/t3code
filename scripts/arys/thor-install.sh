#!/bin/bash
# Installs a THOR Agent build on this Mac. Copied to ~/Backups by thor-ship.sh.
#
#   thor-install.sh launch <zip> <version> <wait|quit>
#     Unpacks <zip> into a staging folder, then starts "run" as a launchd job,
#     so the install survives the app (and any ssh session) going away.
#   thor-install.sh run <version> <wait|quit>
#     wait: waits up to 10 min for the user to quit the app.
#     quit: asks the app to quit, then waits up to 10 min.
#     Then moves the old app to ~/Backups/t3-before-arys<N>-<date>/, installs the
#     staged app, and opens it. Older t3-before-arys* backups are deleted.
set -u

BACKUPS="$HOME/Backups"
SELF="$BACKUPS/thor-install.sh"
LOG="$BACKUPS/thor-install.log"
LABEL="arys.thorinstall"
PLIST="$BACKUPS/$LABEL.plist"
OLD="/Applications/T3 Code (Beta).app"
NEW="/Applications/THOR Agent.app"
WANT_ID="com.t3tools.t3code"
PB=/usr/libexec/PlistBuddy
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }
plist_value() { "$PB" -c "Print :$2" "$1/Contents/Info.plist" 2>/dev/null; }
staging_dir() { echo "$BACKUPS/t3-arys${1##*-arys.}-staging"; }

app_running() {
  [ "$(/usr/bin/osascript -e "application id \"$WANT_ID\" is running" 2>/dev/null)" = "true" ] && return 0
  /usr/bin/pgrep -f "$OLD/Contents/MacOS" >/dev/null 2>&1 && return 0
  /usr/bin/pgrep -f "$NEW/Contents/MacOS" >/dev/null 2>&1
}

launch() {
  local zip="$1" version="$2" mode="$3"
  local staging
  staging="$(staging_dir "$version")"
  [ -f "$zip" ] || { echo "zip not found: $zip" >&2; exit 1; }
  rm -rf "$staging" && mkdir -p "$staging"
  /usr/bin/ditto -x -k "$zip" "$staging" || { echo "unzip failed" >&2; exit 1; }
  local got
  got="$(plist_value "$staging/THOR Agent.app" CFBundleShortVersionString)"
  [ "$got" = "$version" ] || { echo "staged version is '$got', want '$version'" >&2; exit 1; }

  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>$LABEL</string>
<key>ProgramArguments</key><array><string>/bin/bash</string><string>$SELF</string><string>run</string><string>$version</string><string>$mode</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><false/>
<key>StandardOutPath</key><string>$LOG</string>
<key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
EOF
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null
  launchctl bootstrap "gui/$(id -u)" "$PLIST" || { echo "launchctl bootstrap failed" >&2; exit 1; }
  echo "staged $version in $staging; install job $LABEL started (mode: $mode, log: $LOG)"
}

run() {
  local version="$1" mode="$2"
  local staged backup
  staged="$(staging_dir "$version")/THOR Agent.app"
  backup="$BACKUPS/t3-before-arys${version##*-arys.}-$(date +%F)"
  trap 'log "exit"' EXIT
  log "start $version mode=$mode (pid $$)"

  if [ -d "$NEW" ] && [ "$(plist_value "$NEW" CFBundleShortVersionString)" = "$version" ] && [ ! -d "$OLD" ]; then
    log "already installed"; exit 0
  fi
  [ "$(plist_value "$staged" CFBundleShortVersionString)" = "$version" ] || { log "ABORT: staged app missing or wrong version"; exit 1; }

  if [ "$mode" = "quit" ] && app_running; then
    log "ask the app to quit"
    /usr/bin/osascript -e "tell application id \"$WANT_ID\" to quit" >> "$LOG" 2>&1
  fi
  log "waiting for the app to stop (up to 10 min)"
  local i=0
  while app_running && [ $i -lt 600 ]; do sleep 1; i=$((i + 1)); done
  if app_running; then log "ABORT: app still running after 600 s; nothing changed"; exit 1; fi
  log "app stopped after ${i}s"

  mkdir -p "$backup"
  for app in "$OLD" "$NEW"; do
    if [ -d "$app" ]; then
      rm -rf "${backup:?}/$(basename "$app")"
      log "move $app ($(plist_value "$app" CFBundleShortVersionString)) to $backup"
      mv "$app" "$backup/" || { log "ABORT: backup move failed"; exit 1; }
    fi
  done

  log "move staged app to $NEW"
  if ! mv "$staged" "$NEW" || [ "$(plist_value "$NEW" CFBundleShortVersionString)" != "$version" ] \
    || [ "$(plist_value "$NEW" CFBundleIdentifier)" != "$WANT_ID" ]; then
    log "FAIL: install failed; restoring backup"
    rm -rf "$NEW"
    for b in "$backup"/*.app; do [ -d "$b" ] && mv "$b" /Applications/ && log "restored $b"; done
    [ -d "$NEW" ] && /usr/bin/open "$NEW"
    exit 1
  fi
  /usr/bin/xattr -dr com.apple.quarantine "$NEW" >> "$LOG" 2>&1
  touch "$NEW"
  "$LSREGISTER" -f "$NEW" >> "$LOG" 2>&1
  log "installed $(plist_value "$NEW" CFBundleShortVersionString); open"
  /usr/bin/open "$NEW" >> "$LOG" 2>&1

  for old in "$BACKUPS"/t3-before-arys*/ "$BACKUPS"/t3-arys*-staging/; do
    old="${old%/}"
    [ -d "$old" ] && [ "$old" != "$backup" ] && rm -rf "$old" && log "deleted old $old"
  done
  log "done"
}

case "${1:-}" in
  launch) [ $# -eq 4 ] || { echo "usage: $0 launch <zip> <version> <wait|quit>" >&2; exit 2; }; launch "$2" "$3" "$4" ;;
  run) [ $# -eq 3 ] || { echo "usage: $0 run <version> <wait|quit>" >&2; exit 2; }; run "$2" "$3" ;;
  *) echo "usage: $0 launch <zip> <version> <wait|quit> | run <version> <wait|quit>" >&2; exit 2 ;;
esac
