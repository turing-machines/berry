# Account artwork

`strawberry.png` is copied unchanged from the protected legacy Berry application,
`berry/clients/app/assets/strawberry.png`. Its original welcome composition and
headline are adapted in `src/components/account-entry.tsx`.

Provider artwork was downloaded on 2026-10-06 and is packaged locally; rendering
the entry screen makes no provider request.

- `google.png`: https://developers.google.com/static/identity/images/g-logo.png,
  linked by https://developers.google.com/identity/branding-guidelines.
- `apple-continue.png`: Apple's generated button, without image modification:
  https://appleid.cdn-apple.com/appleid/button?type=continue&color=black&border=false&border_radius=24&width=375&height=48&scale=2&locale=en_US

These marks belong to their respective owners. The current social controls are
disabled because the machine account transport implements email only. Artwork
does not establish an OAuth integration or provider approval.
