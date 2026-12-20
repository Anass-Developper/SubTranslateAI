# Security policy

## Supported versions

Security fixes are provided for the latest published version of SubTranslateAI. Older releases may not receive patches.

## Reporting a vulnerability

Please do not disclose a vulnerability in a public issue.

Use GitHub's private vulnerability reporting form in the repository **Security** tab. Include:

- the affected version and component;
- steps to reproduce or a minimal proof of concept;
- the expected impact;
- any suggested mitigation, if you have one.

You should receive an acknowledgement within seven days. Please allow a reasonable remediation period before public disclosure.

## Security boundaries

The app listens on `127.0.0.1` only. It accepts requests from its own extension and from local programs, and rejects websites, other extensions and unexpected host names. The translation engine runs as a separate local process protected by a random key.

Only download installers from the official [release repository](https://github.com/Anass-Developper/SubTranslateAI-Releases/releases). The Windows installer is not code-signed yet, so Windows may show a SmartScreen warning.
