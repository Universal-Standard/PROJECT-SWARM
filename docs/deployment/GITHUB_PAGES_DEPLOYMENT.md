# GitHub Pages status

The standalone GitHub-only variant is retired. Its former Actions-based API and
repository SQLite store are no longer part of the canonical application.

The root React frontend is currently configured for a same-origin Express API
and session-cookie/CSRF authentication. GitHub Pages alone cannot serve those
endpoints. Do not deploy the root app as a working standalone static site or
set an arbitrary API URL; a compatible, tested backend integration is required.

GitHub Pages may still host static documentation or a separately validated
frontend. The two former application deployment workflows were retired to
prevent publishing a broken or credential-bearing frontend.

For a functional installation, use the
[canonical setup guide](../SETUP-GUIDE.md) and the
[self-hosted deployment guide](./SELF_HOSTED_DEPLOYMENT.md).
