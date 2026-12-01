# Branding and third-party marks

Kineticus: AI Telemetry is built by Knight AI+AV for the Cloudflare x U.S. Ski & Snowboard challenge.
It is not an official product of Cloudflare or of U.S. Ski & Snowboard.

## Kineticus (ours)
- `site/brand/kineticus-mark.svg`: one motion trail ending at the athlete on a ground ring, the same
  shape the app draws over video. The trail uses `currentColor`; the athlete dot and ring use
  `--mark-accent` (defaults to team red), so it works in light and dark themes.
- Name written "Kineticus: AI Telemetry" ("Kineticus" is the brand word; "AI Telemetry" is lighter
  and smaller). Short form "Kineticus" in tight spaces.
- Name check, 2026-12-01: web and trademark-aggregator searches found no product or mark named
  Kineticus. Nearby names in sports video exist (KineticLab, KinetiCue, KinetikIQ, KineVision,
  AiKYNETIX); none is the same word.

## Knight AI+AV (ours)
- `site/brand/knight-helm.webp`: the gold helm mark as published on knightaiav.com
  (`assets/media/knight-helm-gold.png`), resized to 384 px. Unaltered otherwise.

## Cloudflare (third party)
- Source: Cloudflare press kit, https://www.cloudflare.com/press-kit/ (downloaded 2026-12-01).
  - `Logos.zip` (78,319 bytes, sha256 00420d13d6541742116e2de5f0fd496a0b6532d9dc00d43c55867c84b43e56a5)
    -> `CF-Logo 1.png` as `site/brand/cloudflare-logo.png`
    (sha256 400b70b8bb7db80da137ef8e8fcb835a692410a3083598964da08ed1756df145).
  - Web badges zip (88,370 bytes, sha256 3cf56fb544c344d9e28aa05bc8cd859257ca06e6fd64bb7b9d1e0f8cdfb6dea3)
    -> `BDES-5287_ProtectedByCloudflareBadge_web_badges_5.png` as `site/brand/cloudflare-protected-badge.png`
    (sha256 3d7b109fb7cd683025818d8c6d5224c565b0b2278099e666c15f7d2d8325067e).
- The press kit states no written usage rules (it points to press@cloudflare.com). We follow the usual
  conservative practice: files used exactly as supplied (no recolouring, stretching, cropping or
  effects), clear space of at least the cloud's height around the logo, and on dark backgrounds the
  logo sits on a light chip because its wordmark is black. The "Protected by Cloudflare" badge is
  accurate: the site is served by Cloudflare Pages. Cloudflare publishes no "Powered by" badge, so
  the AI line reads "Powered by Claude, soon to be Cloudflare" in our own type, next to the logo.
- Cloudflare orange is used only inside these files, never as a theme colour.

## U.S. Ski & Snowboard (third party)
- No logo is used (owner decision, 2026-11-30). The name appears as plain text only, in the line
  "Built for the Cloudflare x U.S. Ski & Snowboard Challenge" and in the intro lockup.
- Team colours (navy, red, white) are used as theme colours; they are common colours, not marks.

## Claude
- "Claude" appears as plain text in "Powered by Claude, soon to be Cloudflare". No Anthropic logo.
