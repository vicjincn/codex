#!/bin/zsh

# Installs two per-user launchd agents for the local EWS-runtime.
# The agents only bind the browser and gateway to localhost. Secrets remain in
# the repository's ignored .env.local file, read by the gateway at runtime.

set -euo pipefail

script_path=${0:A}
workspace_root=${script_path:h:h:h}
launch_agents_dir="$HOME/Library/LaunchAgents"
# Keep the launchd labels stable so an in-place product rename does not create
# duplicate services. Only the visible product identity and new log path change.
log_dir="$HOME/Library/Logs/EWS-runtime"
gateway_label="com.ews.codex-workbench.gateway"
web_label="com.ews.codex-workbench.web"
user_id=$(id -u)

if [[ ! -f "$workspace_root/product/gateway/package.json" || ! -f "$workspace_root/product/web/package.json" ]]; then
  print -u2 -- "This installer must remain in product/scripts inside the EWS-runtime workspace."
  exit 1
fi

pnpm_bin=${EWS_PNPM_BIN:-}
if [[ -z "$pnpm_bin" ]]; then
  pnpm_bin=$(command -v pnpm || true)
fi

if [[ -z "$pnpm_bin" || ! -x "$pnpm_bin" ]]; then
  print -u2 -- "pnpm was not found. Set EWS_PNPM_BIN to its absolute path and retry."
  exit 1
fi

pnpm_directory=${pnpm_bin:h}
source_codex_binary="$workspace_root/codex-rs/target/release/codex"
if [[ ! -x "$source_codex_binary" ]]; then
  print -u2 -- "The source-built Codex binary is missing: $source_codex_binary"
  print -u2 -- "Build it first with: (cd $workspace_root/codex-rs && cargo build -p codex-cli --release)"
  exit 1
fi

mkdir -p "$launch_agents_dir" "$log_dir"

"$pnpm_bin" --filter @ews/web build

xml_escape() {
  local value=$1
  value=${value//&/&amp;}
  value=${value//</&lt;}
  value=${value//>/&gt;}
  print -r -- "$value"
}

write_agent() {
  local label=$1
  local log_name=$2
  shift 2
  local plist_path="$launch_agents_dir/$label.plist"
  local program_arguments=""
  local argument
  local attempt
  local bootstrap_error
  local escaped_argument
  local escaped_workspace
  local escaped_pnpm_directory
  local escaped_codex_binary
  local escaped_log_path

  for argument in "$@"; do
    escaped_argument=$(xml_escape "$argument")
    program_arguments+="      <string>${escaped_argument}</string>"$'\n'
  done
  escaped_workspace=$(xml_escape "$workspace_root")
  escaped_pnpm_directory=$(xml_escape "$pnpm_directory")
  escaped_codex_binary=$(xml_escape "$source_codex_binary")
  escaped_log_path=$(xml_escape "$log_dir/$log_name")

  cat > "$plist_path" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${program_arguments}  </array>
  <key>WorkingDirectory</key>
  <string>${escaped_workspace}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escaped_pnpm_directory}:/usr/local/bin:/usr/bin:/bin</string>
    <key>EWS_CODEX_COMMAND</key>
    <string>${escaped_codex_binary}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${escaped_log_path}.log</string>
  <key>StandardErrorPath</key>
  <string>${escaped_log_path}.error.log</string>
</dict>
</plist>
EOF

  plutil -lint "$plist_path" >/dev/null
  launchctl bootout "gui/$user_id/$label" 2>/dev/null || true
  for attempt in {1..25}; do
    if ! launchctl print "gui/$user_id/$label" >/dev/null 2>&1; then
      break
    fi
    sleep 0.2
  done

  for attempt in {1..5}; do
    if bootstrap_error=$(launchctl bootstrap "gui/$user_id" "$plist_path" 2>&1); then
      launchctl kickstart -k "gui/$user_id/$label"
      return
    fi
    sleep 1
  done

  print -u2 -- "Could not register $label: $bootstrap_error"
  exit 1
}

write_agent "$gateway_label" "gateway" \
  "$pnpm_bin" --filter @ews/gateway start
write_agent "$web_label" "web" \
  "$pnpm_bin" --filter @ews/web exec vite preview --host 127.0.0.1 --port 5173 --strictPort

ready=false
for attempt in {1..30}; do
  if curl --fail --silent --show-error http://127.0.0.1:5173/api/runtime >/dev/null 2>&1; then
    ready=true
    break
  fi
  sleep 1
done

if [[ "$ready" != true ]]; then
  print -u2 -- "EWS-runtime services were registered but did not become healthy."
  print -u2 -- "Inspect logs in: $log_dir"
  exit 1
fi

print -- "EWS-runtime is now managed by launchd."
print -- "Web UI: http://127.0.0.1:5173"
print -- "Gateway log: $log_dir/gateway.log"
print -- "Health check: passed"
