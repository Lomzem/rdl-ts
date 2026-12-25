/**
 * A shell function that shows the diff that git makes without this driver. Git gives a driver only
 * the content of the two versions, so the function puts them into two trees that hold only this
 * file and lets git compare these. So the names, the modes and the settings are the ones of git. The
 * new objects go to a temporary folder, so the repository does not change.
 *
 * It is a shell script because the configuration of git also runs it when this package is missing.
 * The arguments are the ones that git gives to a driver. `gate` runs before the diff appears.
 */
const textDiff = (gate: string) =>
  [
    `t() {`,
    `[ $# -gt 1 ] || { printf "* Unmerged path %s\\n" "$1"; return; };`,
    `set -- "$1" "$2" "$3" "$4" "$5" "$6" "$7" "\${8-$1}" "\${9-}";`,
    // A tree cannot hold the paths that `git diff --no-index` can have, nor two names without a
    // rename. Such files are not in the repository, so git can read them from their paths.
    `n=; k=$(git rev-parse --git-path objects 2>/dev/null) || n=1;`,
    `for p in "$1" "$8"; do case $p in /*|../*) n=1;; esac; done;`,
    `case $3$6 in *[!0]*) ;; *) case $9 in "similarity index "*) ;; *) n=1;; esac;; esac;`,
    `[ -z "$n" ] || { ${gate}`,
    `git --no-pager diff --no-ext-diff --no-index --binary \${NO_COLOR:+--no-color} -- "$2" "$5";`,
    `case $? in 0|1|141) return 0;; *) return 1;; esac; };`,
    `d=$(mktemp -d "\${TMPDIR:-/tmp}/rdl-diff-XXXXXX") || return;`,
    `trap 'rm -rf "$d"' EXIT; trap 'exit 130' INT TERM HUP;`,
    `mkdir "$d/info" && (CDPATH= cd -- "$k" && pwd) > "$d/info/alternates" || return;`,
    `o() { GIT_OBJECT_DIRECTORY=$d git -c core.safecrlf=false "$@"; };`,
    `b() { case $2 in *[!0]*) echo "$2";; *) o hash-object -w -- "$1";; esac; };`,
    `x=$(b "$2" "$3") && y=$(b "$5" "$6") || return;`,
    `c=; r=-M01%;`,
    `case $9 in "similarity index "?%?"copy from "*|"similarity index "??%?"copy from "*|"similarity index "???%?"copy from "*) c=1; r="-C01% --find-copies-harder";; esac;`,
    `{ [ "$x" = . ] || printf "%s %s\\ta/%s\\0" "$4" "$x" "$1";`,
    `[ -z "$c" ] || printf "%s %s\\tb/%s\\0" "$4" "$x" "$1";`,
    `[ "$y" = . ] || printf "%s %s\\tb/%s\\0" "$7" "$y" "$8"; } |`,
    `GIT_INDEX_FILE=$d/index o update-index -z --index-info || return;`,
    `w=$(GIT_INDEX_FILE=$d/index o write-tree --missing-ok) && e=$(git hash-object -t tree /dev/null) || return;`,
    `[ "$x" = . ] && x=$e || x=$w:a; [ "$y" = . ] && y=$e || y=$w:b;`,
    `${gate}`,
    `o --no-pager diff --no-ext-diff --binary \${NO_COLOR:+--no-color} $r "$x" "$y";`,
    // The status 141 means that the user closed the pager.
    `case $? in 0|141) return 0;; *) return 1;; esac; };`,
  ]
    .filter(Boolean)
    .join(" ");

/** Shows the diff after a line on the standard input, or nothing if the input ends without one. */
export const gatedTextDiff = `${textDiff("read -r _ || return;")} t "$@"`;
/**
 * The command that git runs for a file. Git stops if its driver fails or is not installed, so the
 * shell then shows the text diff without this package.
 */
export const driverCommand = [
  textDiff(""),
  `f() { if command -v rdl-diff >/dev/null; then rdl-diff "$@" && return;`,
  `elif [ "$GIT_DIFF_PATH_COUNTER" = 1 ]; then echo "rdl-diff is not on PATH" >&2; fi; t "$@"; }; f`,
].join(" ");
