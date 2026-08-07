#!/bin/zsh

# Installs two per-user launchd agents for the local Expert Workbench.
# The agents only bind the browser and gateway to localhost. Secrets remain in
# the repository's ignored .env.local file, read by the gateway at runtime.

set -euo pipefail

script_path=${0:A}
workspace_root=${script_path:h:h:h}
launch_agents_dir="$HOME/Library/LaunchAgents"
log_dir="$HOME/Library/Logs/EWS-Codex"
gateway_label="com.ews.codex-workbench.gateway"
web_label="com.ews.codex-workbench.web"
user_id=$(id -u)

if [[ ! -f "$workspace_root/product/gateway/package.json" || ! -f "$workspace_root/product/web/package.json" ]]; then
  print -u2 -- "This installer must remain in product/scripts inside the EWS-Codex workspace."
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

write_agent() {
  local label=$1
  local log_name=$2
  shift 2
  local plist_path="$launch_agents_dir/$label.plist"
  local program_arguments=""
  local argument
  local attempt
  local bootstrap_error

  for argument in "$@"; do
    program_arguments+="      <string>${argument}</string>"$'\n'
  done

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
  <string>${workspace_root}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${pnpm_directory}:/usr/local/bin:/usr/bin:/bin</string>
    <key>EWS_CODEX_COMMAND</key>
    <string>${source_codex_binary}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${log_dir}/${log_name}.log</string>
  <key>StandardErrorPath</key>
  <string>${log_dir}/${log_name}.error.log</string>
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
  "$pnpm_bin" --filter @ews/web dev -- --port 5173

print -- "The local workbench is now managed by launchd."
print -- "Web UI: http://127.0.0.1:5173"
print -- "Gateway log: $log_dir/gateway.log"
