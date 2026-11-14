#!/usr/bin/env sh
# Navyix one-click installer for macOS and Linux (including WSL). Works when Node.js is NOT installed yet.
#
#   ./install.sh              detect, show the plan, ask, install, set up and start
#   ./install.sh --dry-run    print the plan and change nothing
#   ./install.sh --yes        unattended: no questions
#   ./install.sh --no-start   install and set up, do not start the services
#   ./install.sh --user-local install Node from the official tarball into .navyix/runtime (no admin rights, no package manager)
#
# What it can change: it installs Node.js (package manager, or an official nodejs.org tarball verified against its
# published SHA-256 into .navyix/runtime/node inside this checkout), then runs `node scripts/navyix.mjs setup` and `start`.
# pnpm is provisioned by corepack inside setup. Docker is only reported (it is needed for the acceptance labs and a local
# database, not for the app). It never installs anything globally with npm, never touches other projects' containers or
# ports, never writes secrets or default credentials, and never edits your shell profile.
#
# Exit codes: 0 ok / nothing to do, 1 a step failed, 2 bad usage, 3 unsupported OS or architecture, 4 consent needed
# (non-interactive without --yes), 5 checksum mismatch (nothing installed), 6 a required tool is missing.
#
# Test hooks (only read when NAVYIX_INSTALL_TEST=1; used by scripts/test/install-plan.test.mjs with --dry-run):
# NAVYIX_INSTALL_OS, NAVYIX_INSTALL_ARCH, NAVYIX_OS_RELEASE, NAVYIX_FAKE_HAVE, NAVYIX_FAKE_UID, NAVYIX_FAKE_NODE_VERSION,
# NAVYIX_FAKE_CANDIDATE, NAVYIX_FAKE_WSL.
set -u

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || exit 1
cd "$ROOT" || exit 1
YES=0; DRY=0; NOSTART=0; USERLOCAL=0

usage() { sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; }
say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
die() { code=$1; shift; printf '[FAIL] %s\n' "$*" >&2; exit "$code"; }

for a in "$@"; do
  case "$a" in
    --yes|-y) YES=1 ;;
    --dry-run) DRY=1 ;;
    --no-start) NOSTART=1 ;;
    --user-local) USERLOCAL=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n\n' "$a" >&2; usage >&2; exit 2 ;;
  esac
done

TEST=0; [ "${NAVYIX_INSTALL_TEST:-}" = "1" ] && TEST=1
# have <command>: real lookup, or the injected list in test mode.
have() {
  if [ "$TEST" = 1 ] && [ -n "${NAVYIX_FAKE_HAVE+x}" ]; then
    case " $NAVYIX_FAKE_HAVE " in *" $1 "*) return 0 ;; *) return 1 ;; esac
  fi
  command -v "$1" >/dev/null 2>&1
}
version_ge() { awk -v a="$1" -v b="$2" 'BEGIN{split(a,x,".");split(b,y,".");for(i=1;i<=3;i++){if((x[i]+0)>(y[i]+0))exit 0;if((x[i]+0)<(y[i]+0))exit 1}exit 0}'; }

# ---------- detect ----------
if [ "$TEST" = 1 ] && [ -n "${NAVYIX_INSTALL_OS:-}" ]; then OS=$NAVYIX_INSTALL_OS; else OS=$(uname -s); fi
if [ "$TEST" = 1 ] && [ -n "${NAVYIX_INSTALL_ARCH:-}" ]; then ARCH_RAW=$NAVYIX_INSTALL_ARCH; else ARCH_RAW=$(uname -m); fi
case "$OS" in
  Linux) OSN=linux; DIST=linux ;;
  Darwin) OSN=macos; DIST=darwin ;;
  *) die 3 "Unsupported OS '$OS'. On Windows use install.cmd or install.ps1." ;;
esac
case "$ARCH_RAW" in
  x86_64|amd64) ARCH=x64 ;;
  aarch64|arm64) ARCH=arm64 ;;
  armv7l) ARCH=armv7l ;;
  *) die 3 "Unsupported CPU architecture '$ARCH_RAW' (supported: x64, arm64, armv7l on Linux)." ;;
esac
[ "$OSN" = macos ] && [ "$ARCH" = armv7l ] && die 3 "Unsupported CPU architecture '$ARCH_RAW' on macOS."

WSL=no
if [ "$TEST" = 1 ] && [ -n "${NAVYIX_FAKE_WSL:-}" ]; then [ "$NAVYIX_FAKE_WSL" = 1 ] && WSL=yes
elif [ "$OSN" = linux ] && [ -r /proc/version ] && grep -qi microsoft /proc/version 2>/dev/null; then WSL=yes; fi

DISTRO_NAME=$( [ "$OSN" = macos ] && printf 'macOS %s' "$(sw_vers -productVersion 2>/dev/null || echo unknown)" || echo "Linux" )
DISTRO_ID=""; DISTRO_LIKE=""
if [ "$OSN" = linux ]; then
  OSREL=/etc/os-release; [ "$TEST" = 1 ] && [ -n "${NAVYIX_OS_RELEASE:-}" ] && OSREL=$NAVYIX_OS_RELEASE
  if [ -r "$OSREL" ]; then
    DISTRO_ID=$(sed -n 's/^ID=//p' "$OSREL" | head -1 | tr -d '"')
    DISTRO_LIKE=$(sed -n 's/^ID_LIKE=//p' "$OSREL" | head -1 | tr -d '"')
    pretty=$(sed -n 's/^PRETTY_NAME=//p' "$OSREL" | head -1 | tr -d '"'); [ -n "$pretty" ] && DISTRO_NAME=$pretty
  fi
fi

# Package manager: macOS = Homebrew; Linux = by distribution family, then whichever exists.
PM=none
if [ "$OSN" = macos ]; then
  if have brew; then PM=brew; elif [ -x /opt/homebrew/bin/brew ] || [ -x /usr/local/bin/brew ]; then PM=brew; fi
else
  fam=" $DISTRO_ID $DISTRO_LIKE "
  case "$fam" in
    *" debian "*|*" ubuntu "*) have apt-get && PM=apt ;;
    *" fedora "*|*" rhel "*|*" centos "*) have dnf && PM=dnf ;;
    *" arch "*) have pacman && PM=pacman ;;
    *" suse "*|*" opensuse "*|*" sles "*) have zypper && PM=zypper ;;
  esac
  if [ "$PM" = none ]; then
    for c in apt-get:apt dnf:dnf pacman:pacman zypper:zypper; do have "${c%%:*}" && { PM=${c##*:}; break; }; done
  fi
fi

if [ "$TEST" = 1 ] && [ -n "${NAVYIX_FAKE_UID:-}" ]; then UID_NOW=$NAVYIX_FAKE_UID; else UID_NOW=$(id -u); fi
PRIV=none
if [ "$UID_NOW" = 0 ]; then PRIV=root; elif have sudo; then PRIV=sudo; fi
SUDO=""; [ "$PRIV" = sudo ] && SUDO="sudo "

MIN=$(sed -n 's/.*"node": *">=\([0-9][0-9.]*\)".*/\1/p' package.json 2>/dev/null | head -1); MIN=${MIN:-22.16.0}

# Node already usable? (system node, or the user-local runtime from an earlier run)
LOCAL_NODE_DIR="$ROOT/.navyix/runtime/node"
NODE_V=""
if [ "$TEST" = 1 ] && [ -n "${NAVYIX_FAKE_NODE_VERSION+x}" ]; then NODE_V=$NAVYIX_FAKE_NODE_VERSION
else
  if [ -x "$LOCAL_NODE_DIR/bin/node" ] && ! have node; then PATH="$LOCAL_NODE_DIR/bin:$PATH"; export PATH; fi
  if have node; then NODE_V=$(node -v 2>/dev/null | sed 's/^v//'); fi
fi
NODE_OK=0; [ -n "$NODE_V" ] && version_ge "$NODE_V" "$MIN" && NODE_OK=1

# Candidate version the package manager would install (only trusted when it meets the minimum).
candidate() {
  if [ "$TEST" = 1 ] && [ -n "${NAVYIX_FAKE_CANDIDATE+x}" ]; then printf '%s' "$NAVYIX_FAKE_CANDIDATE"; return; fi
  case "$PM" in
    apt) apt-cache policy nodejs 2>/dev/null | sed -n 's/^ *Candidate: *\([0-9][0-9.]*\).*/\1/p' | head -1 ;;
    dnf) dnf -q repoquery --qf '%{version}\n' nodejs 2>/dev/null | sort -t. -k1,1n -k2,2n -k3,3n | tail -1 ;;
    pacman) pacman -Si nodejs 2>/dev/null | sed -n 's/^Version *: *\([0-9][0-9.]*\).*/\1/p' | head -1 ;;
    zypper) zypper --non-interactive info nodejs22 2>/dev/null | sed -n 's/^Version *: *\([0-9][0-9.]*\).*/\1/p' | head -1 ;;
    brew) echo "$MIN" ;;
  esac
}

METHOD=none; REASON=""
if [ "$NODE_OK" = 0 ]; then
  if [ "$USERLOCAL" = 1 ]; then METHOD=tarball; REASON="--user-local requested"
  elif [ "$PM" = brew ]; then METHOD=brew
  elif [ "$PM" = none ]; then METHOD=tarball; REASON="no supported package manager found"
  elif [ "$PRIV" = none ]; then METHOD=tarball; REASON="no root access and no sudo, so a package manager cannot be used"
  else
    CAND=$(candidate)
    if [ -n "$CAND" ] && version_ge "$CAND" "$MIN"; then METHOD=pm
    elif [ -n "$CAND" ]; then METHOD=tarball; REASON="$PM offers Node $CAND which is older than $MIN"
    else METHOD=tarball; REASON="$PM does not offer a Node release known to be >= $MIN"; fi
  fi
fi
NEED_FETCH=0
if [ "$METHOD" = tarball ] && ! have curl && ! have wget; then NEED_FETCH=1; fi
TAR_NAME="node-v22.x-$DIST-$ARCH.tar.gz"
TAR_BASE="https://nodejs.org/dist/latest-v22.x"

fetch_tools_command() {
  case "$PM" in
    apt) printf '%sapt-get update && %sapt-get install -y curl ca-certificates' "$SUDO" "$SUDO" ;;
    dnf) printf '%sdnf install -y curl ca-certificates' "$SUDO" ;;
    pacman) printf '%spacman -S --noconfirm --needed curl ca-certificates' "$SUDO" ;;
    zypper) printf '%szypper --non-interactive install curl ca-certificates' "$SUDO" ;;
  esac
}
pm_command() {
  case "$PM" in
    apt) printf '%sapt-get update && %sapt-get install -y nodejs npm' "$SUDO" "$SUDO" ;;
    dnf) printf '%sdnf install -y nodejs npm' "$SUDO" ;;
    pacman) printf '%spacman -S --noconfirm --needed nodejs npm' "$SUDO" ;;
    zypper) printf '%szypper --non-interactive install nodejs22 npm22' "$SUDO" ;;
  esac
}
docker_hint() {
  if [ "$OSN" = macos ]; then say "      Install Docker Desktop: https://docs.docker.com/desktop/setup/install/mac-install/ (or: brew install --cask docker)";
  else say "      Install Docker Engine: https://docs.docker.com/engine/install/ (WSL: use Docker Desktop with WSL integration)"; fi
}

# ---------- plan ----------
step "Navyix installer: what I found"
say "  System:          $DISTRO_NAME, $ARCH_RAW ($OSN/$ARCH)$( [ "$WSL" = yes ] && printf ', running under WSL' )"
say "  Package manager: $PM"
say "  Privileges:      $( case "$PRIV" in root) echo 'running as root';; sudo) echo 'not root, sudo is available';; *) echo 'not root, no sudo';; esac )"
if [ "$NODE_OK" = 1 ]; then say "  Node.js:         v$NODE_V (needs >= $MIN): OK"
elif [ -n "$NODE_V" ]; then say "  Node.js:         v$NODE_V is too old (needs >= $MIN)"
else say "  Node.js:         not found (needs >= $MIN)"; fi
say "  pnpm:            provisioned by corepack (pinned in package.json) during setup; nothing global is installed with npm"
if have docker; then say "  Docker:          found (optional; used only by the acceptance labs and a local database)"
else say "  Docker:          not found. Optional: only the acceptance labs and a local database need it. It is NOT installed by this script."; docker_hint; fi

step "Plan"
N=0
case "$METHOD" in
  none) say "  Node.js is already fine; nothing to install." ;;
  brew) N=$((N+1)); say "  $N. Install Node.js with Homebrew:   brew install node          (from the Homebrew core formula repository)" ;;
  pm) N=$((N+1)); say "  $N. Install Node.js with $PM:   $(pm_command)          (from your distribution's package repository, Node $CAND)" ;;
  tarball)
    if [ "$NEED_FETCH" = 1 ]; then
      N=$((N+1))
      if [ "$PM" != none ] && [ "$PM" != brew ] && [ "$PRIV" != none ]; then say "  $N. Install curl and CA certificates (needed to download Node.js; neither curl nor wget was found):   $(fetch_tools_command)"
      else say "  $N. (blocked) neither curl nor wget is installed and there is no package manager or root access to add one; install curl, then re-run"; fi
    fi
    N=$((N+1)); say "  $N. Download Node.js $TAR_NAME from $TAR_BASE/ (official nodejs.org), verify it against the published SHASUMS256.txt, and unpack it into"
    say "     $LOCAL_NODE_DIR  ($REASON). No admin rights needed; nothing outside this folder changes." ;;
esac
N=$((N+1)); say "  $N. Run: node scripts/navyix.mjs setup     (corepack pnpm, dependencies, .env from .env.example, generated assets)"
if [ "$NOSTART" = 0 ]; then N=$((N+1)); say "  $N. Run: node scripts/navyix.mjs start     (web + API on free ports; one instance per checkout)"; fi
say ""
say "  Not touched: other projects' containers or ports, your shell profile, secrets, global npm packages."

if [ "$DRY" = 1 ]; then say ""; say "Dry run: nothing was changed."; exit 0; fi

if [ "$YES" = 0 ]; then
  if [ -t 0 ]; then
    printf '\nProceed? [y/N] '; read -r answer
    case "$answer" in y|Y|yes|YES) ;; *) say "Cancelled. Nothing was changed."; exit 0 ;; esac
  else
    die 4 "This needs your consent and no terminal is attached. Re-run with --yes to proceed, or --dry-run to only see the plan."
  fi
fi

# ---------- act ----------
fetch() { if have curl; then curl -fsSL --retry 3 -o "$2" "$1"; elif have wget; then wget -q -O "$2" "$1"; else return 1; fi; }
sha256_of() {
  if have sha256sum; then sha256sum "$1" | awk '{print $1}'
  elif have shasum; then shasum -a 256 "$1" | awk '{print $1}'
  elif have openssl; then openssl dgst -sha256 "$1" | awk '{print $NF}'
  else return 1; fi
}
install_tarball() {
  if ! have curl && ! have wget; then
    if [ "$PM" != none ] && [ "$PM" != brew ] && [ "$PRIV" != none ]; then
      say "  installing curl and CA certificates with $PM"
      case "$PM" in
        apt) $SUDO apt-get update && $SUDO apt-get install -y curl ca-certificates ;;
        dnf) $SUDO dnf install -y curl ca-certificates ;;
        pacman) $SUDO pacman -S --noconfirm --needed curl ca-certificates ;;
        zypper) $SUDO zypper --non-interactive install curl ca-certificates ;;
      esac || die 1 "$PM could not install curl."
      hash -r 2>/dev/null
    fi
  fi
  have curl || have wget || die 6 "curl or wget is required to download Node.js."
  have tar || die 6 "tar is required to unpack Node.js."
  { have sha256sum || have shasum || have openssl; } || die 6 "sha256sum, shasum or openssl is required to verify the download."
  tmp=$(mktemp -d 2>/dev/null || mktemp -d -t navyix) || die 1 "Could not create a temporary folder."
  trap 'rm -rf "$tmp"' EXIT
  say "  downloading $TAR_BASE/SHASUMS256.txt"
  fetch "$TAR_BASE/SHASUMS256.txt" "$tmp/SHASUMS256.txt" || die 1 "Could not download the checksum list from nodejs.org."
  line=$(grep -E " node-v[0-9]+\.[0-9]+\.[0-9]+-$DIST-$ARCH\.tar\.gz\$" "$tmp/SHASUMS256.txt" | head -1)
  [ -n "$line" ] || die 1 "nodejs.org lists no Node 22 build for $DIST-$ARCH."
  want=$(printf '%s' "$line" | awk '{print $1}'); file=$(printf '%s' "$line" | awk '{print $2}')
  say "  downloading $TAR_BASE/$file"
  fetch "$TAR_BASE/$file" "$tmp/$file" || die 1 "Download failed."
  got=$(sha256_of "$tmp/$file") || die 6 "Could not compute SHA-256."
  if [ "$got" != "$want" ]; then die 5 "Checksum mismatch for $file (expected $want, got $got). Nothing was installed."; fi
  say "  checksum verified ($want)"
  tar -xzf "$tmp/$file" -C "$tmp" || die 1 "Could not unpack $file."
  mkdir -p "$ROOT/.navyix/runtime" && rm -rf "$LOCAL_NODE_DIR" && mv "$tmp/${file%.tar.gz}" "$LOCAL_NODE_DIR" || die 1 "Could not place Node.js in $LOCAL_NODE_DIR."
  PATH="$LOCAL_NODE_DIR/bin:$PATH"; export PATH
  say "  installed Node $(node -v) into $LOCAL_NODE_DIR (the ./navyix.sh wrapper finds it automatically)"
}

step "Installing"
case "$METHOD" in
  brew)
    [ -x /opt/homebrew/bin/brew ] && ! have brew && PATH="/opt/homebrew/bin:$PATH"; [ -x /usr/local/bin/brew ] && ! have brew && PATH="/usr/local/bin:$PATH"
    brew install node || die 1 "brew install node failed."
    hash -r 2>/dev/null ;;
  pm)
    case "$PM" in
      apt) $SUDO apt-get update && $SUDO apt-get install -y nodejs npm ;;
      dnf) $SUDO dnf install -y nodejs npm ;;
      pacman) $SUDO pacman -S --noconfirm --needed nodejs npm ;;
      zypper) $SUDO zypper --non-interactive install nodejs22 npm22 ;;
    esac || die 1 "$PM could not install Node.js. Re-run with --user-local to use the official tarball instead."
    hash -r 2>/dev/null ;;
  tarball) install_tarball ;;
  none) say "  Node.js is already fine." ;;
esac

have node || die 1 "Node.js is still not on PATH after the install. Open a new terminal and re-run ./install.sh."
NODE_V=$(node -v | sed 's/^v//')
version_ge "$NODE_V" "$MIN" || { if [ "$METHOD" = pm ] || [ "$METHOD" = brew ]; then say "  installed Node v$NODE_V is older than $MIN; switching to the official tarball"; install_tarball; NODE_V=$(node -v | sed 's/^v//'); else die 1 "Node v$NODE_V is older than $MIN."; fi; }
say "  Node.js v$NODE_V ready"

step "Setting up Navyix"
node scripts/navyix.mjs setup || die 1 "Setup failed. Run: node scripts/navyix.mjs doctor"
if [ "$NOSTART" = 0 ]; then
  step "Starting Navyix"
  node scripts/navyix.mjs start || die 1 "Start failed. Run: node scripts/navyix.mjs doctor"
fi
say ""
say "Done. Next time use ./navyix.sh start | stop | status | doctor"
exit 0
