;; .guix/manifest.scm — the toolchain this project's gates and release run in.
;;
;; Every tool is declared here rather than taken from the host or installed by a
;; CI action. The failure this prevents is concrete: this project's first release
;; ran against whichever `npm` the host had first on PATH, which was 10.9.8 from a
;; different toolchain, while `npm trust` needs 11.15 — the same command worked or
;; failed depending on which absolute path was typed. A declared toolchain has one
;; answer.
;;
;; What is here, and why each:
;;   pnpm    the package manager: installs, builds, tests and publishes. Resolves
;;           from the organisation's channel, which is where it is carried at all
;;           (`guix package -A ^pnpm` is empty upstream).
;;   node    the runtime pnpm and the build run on. pnpm 12 needs >= 20.19.
;;   python  runs `scripts/check-pairing.py`, the README language-pair check.
;;   git     the gates that resolve files and the release that tags.
;;   bash, coreutils  what the workflow's `run:` blocks are written in: they
;;           call `ls`, `mkdir` and `tar`, and an undeclared one is whatever the
;;           image happens to carry.
;;
;; Expanding this list costs every consumer substituted downloads on a cold run.
;; Add what a gate actually invokes, not what looks tidy.
;;
;; Packages use explicit module qualifiers: a bare name forces the reader to know
;; which module exports it, and the binding name is not what `guix show` prints.

(packages->manifest
 (list (@ (astra packages pnpm) pnpm-12.16)
       (@ (gnu packages node) node)
       (@ (gnu packages python) python)
       (@ (gnu packages base) coreutils)
       (@ (gnu packages bash) bash)
       (@ (gnu packages version-control) git)))
