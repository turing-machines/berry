#!/bin/sh
set -eu

berry_install() {
  berry_repository=${BERRY_REPOSITORY:-'@@REPOSITORY@@'}
  case "$(uname -s)" in
    Linux) berry_platform=linux ;;
    Darwin) berry_platform=darwin ;;
    *) echo 'Use install.ps1 on Windows.' >&2; return 1 ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) berry_arch=x64 ;;
    arm64|aarch64) berry_arch=arm64 ;;
    *) echo 'Berry requires x64 or arm64.' >&2; return 1 ;;
  esac
  case "$berry_platform" in
    darwin) berry_data="$HOME/Library/Application Support/Berry" ;;
    linux) case ${XDG_DATA_HOME:-} in
      /*) berry_data="$XDG_DATA_HOME/berry" ;;
      *) berry_data="$HOME/.local/share/berry" ;;
    esac ;;
  esac
  berry_base=${BERRY_INSTALL_DIR:-"$berry_data/cli"}
  berry_bin=${BERRY_BIN_DIR:-"$HOME/.local/bin"}
  mkdir -p "$berry_base" "$berry_bin"
  berry_base=$(CDPATH= cd -- "$berry_base" && pwd)
  berry_bin=$(CDPATH= cd -- "$berry_bin" && pwd)
  berry_temp=$(mktemp -d "$berry_base/.install.XXXXXXXX")
  berry_cleanup() { rm -r "$berry_temp"; }
  trap berry_cleanup EXIT HUP INT TERM
  # Select once for this machine, then download from that immutable release.
  berry_download() { curl -fSL --connect-timeout 30 --speed-time 120 --speed-limit 1 "$@"; }
  echo '[1/7] Finding the latest Berry release...' >&2
  berry_checksum=$(berry_download --retry 3 --retry-connrefused --silent -w '%{url_effective}' \
    "$berry_repository/install?target=$berry_platform-$berry_arch" -o "$berry_temp/expected")
  berry_url=${berry_checksum%/berry.tar.gz.sha256}
  [ "$berry_url" != "$berry_checksum" ] || { echo 'Invalid Berry download location.' >&2; return 1; }
  berry_attempt=0
  echo '[2/7] Downloading Berry...' >&2
  # Let this loop own retries. With --retry, macOS curl can return success
  # after a partial transfer and leave the archive truncated.
  until berry_download --progress-bar -C - "$berry_url/berry.tar.gz" -o "$berry_temp/berry.tar.gz"; do
    case $? in 6|7|18|28|52|55|56|92) ;; *) return 1 ;; esac
    [ "$berry_attempt" -lt 3 ] || return 1
    berry_attempt=$((berry_attempt + 1))
    sleep "$berry_attempt"
  done
  echo '[3/7] Verifying archive checksum...' >&2
  if command -v sha256sum >/dev/null 2>&1; then
    berry_digest=$(sha256sum "$berry_temp/berry.tar.gz" | cut -d ' ' -f 1)
  else
    berry_digest=$(shasum -a 256 "$berry_temp/berry.tar.gz" | cut -d ' ' -f 1)
  fi
  [ "$berry_digest" = "$(cat "$berry_temp/expected")" ] || { echo 'Berry checksum mismatch.' >&2; return 1; }
  echo '[4/7] Extracting Berry...' >&2
  mkdir "$berry_temp/$berry_digest"
  tar -xzf "$berry_temp/berry.tar.gz" -C "$berry_temp/$berry_digest"
  echo '[5/7] Installing Berry...' >&2
  "$berry_temp/$berry_digest/berry" --help >/dev/null
  berry_destination="$berry_base/$berry_digest"
  # Both installers move the same basename into the parent. A losing rename
  # cannot nest its extracted files inside the winning immutable release.
  if [ ! -d "$berry_destination" ]; then mv "$berry_temp/$berry_digest" "$berry_base/" || [ -d "$berry_destination" ]; fi
  "$berry_destination/berry" --install "$berry_bin"
  echo '[6/7] Setting up the berry command...' >&2
  # The pipe runs in a child shell. Its inherited PATH says nothing about
  # what a new login or interactive shell will discover.
  if [ -z "${BERRY_BIN_DIR:-}" ]; then
    berry_path='if [ "$(command -v berry)" != "$HOME/.local/bin/berry" ]; then export PATH="$HOME/.local/bin:$PATH"; fi'
    berry_profile_add() {
      mkdir -p "$(dirname "$1")"
      if [ ! -f "$1" ] || ! grep -Fqx "$berry_path" "$1"; then printf '\n%s\n' "$berry_path" >> "$1"; fi
    }
    berry_shell=${SHELL:-sh}
    case "${berry_shell##*/}" in
      zsh) berry_profile_add "${ZDOTDIR:-$HOME}/.zshenv" ;;
      fish)
        berry_path='fish_add_path --move --prepend --path "$HOME/.local/bin"'
        berry_profile_add "${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/berry.fish" ;;
      bash)
        berry_profile_add "$HOME/.bashrc"
        if [ -f "$HOME/.bash_profile" ]; then berry_profile_add "$HOME/.bash_profile"
        elif [ -f "$HOME/.bash_login" ]; then berry_profile_add "$HOME/.bash_login"
        else berry_profile_add "$HOME/.profile"; fi ;;
      *) berry_profile_add "$HOME/.profile" ;;
    esac
  fi
  if [ "$(command -v berry)" != "$berry_bin/berry" ]; then
    export PATH="$berry_bin:$PATH"
    if [ -n "${BERRY_BIN_DIR:-}" ]; then printf 'Prepend your custom command directory to PATH: %s\n' "$berry_bin"
    elif [ "${berry_shell##*/}" = fish ]; then printf 'Enable berry in this shell: %s\n' "$berry_path"
    else echo 'Enable berry in this shell: export PATH="$HOME/.local/bin:$PATH"'; fi
  fi
  [ "$(command -v berry)" = "$berry_bin/berry" ] || { echo "Your shell resolves berry to another command. Installed launcher: $berry_bin/berry" >&2; return 1; }
  echo '[7/7] Cleaning up temporary files...' >&2
  trap - EXIT HUP INT TERM
  berry_cleanup
  echo "Berry installed: $berry_base"
  echo 'Run berry in your project directory to open Shell.'
}

berry_install
