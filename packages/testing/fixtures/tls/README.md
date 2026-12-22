# Test-only TLS material

A certificate authority and a server certificate for `localhost` / `127.0.0.1`, used by tests that
check certificate verification on outbound calls (TC-RMT-027). They protect nothing: the server key
is public by being in this repository, and the authority's own key was deleted after signing.
Never trust `ca.pem` outside a test process.

| File             | What it is                                               |
| ---------------- | -------------------------------------------------------- |
| `ca.pem`         | The test authority's certificate (`NODE_EXTRA_CA_CERTS`) |
| `server.pem`     | Server certificate signed by it, valid for loopback      |
| `server-key.pem` | The server certificate's private key                     |
