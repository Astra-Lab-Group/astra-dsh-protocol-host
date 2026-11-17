;; .guix/manifest.scm — toolchain for the protocol-host gates.
;; Same pin as astra-harness (the channels file is copied verbatim); entries
;; cover only what the gates invoke: node runtime, pnpm from the fleet channel (my-pkgs), and TLS
;; roots for the npm registry.

(packages->manifest
 (list (@ (gnu packages bash) bash)

        (@ (my-pkgs pnpm) pnpm)       (@ (gnu packages base) coreutils)
       (@ (gnu packages node) node-lts)
       (@ (gnu packages nss) nss-certs)))
