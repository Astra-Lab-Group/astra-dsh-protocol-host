;; .guix/channels.scm — the explicit channel pin for CI and local gates.
;;
;; guix time-machine resolves this pin to a checkout; the pin is the
;; reproducibility contract (see docs/design/distribution.md for the layering).
;; The executor image supplies the Guix binary only; everything the gates
;; invoke resolves from this file, so the pin — not the image tag — is the
;; source of truth.
;;
;; Bump policy: event-driven only (an upstream rename or removal this manifest
;; uses, a guix-daemon security advisory, or a node major gap). A Guix release
;; is a reminder to re-check the pin, never a gate. Never auto-bump on a
;; schedule.
;;
;; FORM: keep `(commit "...")` on ONE line — the CI verifier greps it
;; line-wise, and `guix describe -f channels` pretty-prints it in a layout
;; that must not be pasted back.

(list (channel
        (name 'guix)
        (url "https://git.guix.gnu.org/guix.git")
        (branch "master")
        (commit "5ceffb60e55b86920fd720817dd24b0e1f900ac1")
        (introduction (make-channel-introduction "9edb3f66fd807b096b48283debdcddccfea34bad" (openpgp-fingerprint "BBB0 2DDF 2CEA F6A8 0D1D  E643 A2A0 6DF2 A33A 54FA")))))
