# Security policy

## Reporting a vulnerability

Report vulnerabilities privately, never in a public issue or pull request:

- preferred: [GitHub's private form](https://github.com/Nickbur/sidedrop_app/security/advisories/new). The "Report a
  vulnerability" button on this repository's Security tab opens it, too;
- or email support@burakov.net with the subject "Sidedrop security".

Include what you found, how to reproduce it, and the browser and the commit you tested. A suggested fix helps.

The reports that matter most here: joining a room without its code or link, reading or changing a transfer from outside,
a received file or text that runs something on the page, and file names or contents that reach a server. Reports about the
signaling server and the relay behind sidedrop.burakov.net go through the same channels, although their code is not here.

## What happens next

- I acknowledge your report within 7 days.
- I confirm the issue, fix it and release the fix, and keep you informed along the way.
- Disclosure is coordinated: publish your findings only after the fix is released, or 90 days after your report,
  whichever comes first. If a fix needs longer, I'll ask you before that date and explain why.
- Testing and analyzing this code for security research, including paid audits, is allowed by its license.

## Supported versions

Security fixes go to the `main` branch, the one sidedrop.burakov.net is built from. A copy of your own gets them when you
pull and build it again.

## Acknowledgements

Researchers who report a valid vulnerability are thanked here, with their consent and under the name they choose.

No reports yet.
